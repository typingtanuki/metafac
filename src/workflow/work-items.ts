import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const MAX_WORK_ITEM_BYTES = 1_048_576;
const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);
const jsonObjectSchema = z.record(z.string(), jsonValueSchema);
const workItemRecordSchema = z.object({
  version: z.literal(1),
  id: z.uuid(),
  title: z.string().trim().min(1).max(300),
  status: z.enum(["active", "paused", "completed", "failed"]),
  stage: z.string().trim().min(1).max(200),
  inputs: jsonObjectSchema,
  artifacts: jsonObjectSchema,
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();

export type WorkItemJsonValue = null | boolean | number | string | WorkItemJsonValue[] | { [key: string]: WorkItemJsonValue };
type JsonValue = WorkItemJsonValue;
type JsonObject = Record<string, JsonValue>;
type WorkItemStatus = "active" | "paused" | "completed" | "failed";

export type WorkItemSchemas<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
> = {
  inputs: z.ZodType<TInputs>;
  artifacts: { [K in keyof TArtifacts]: z.ZodType<TArtifacts[K]> };
};

export type WorkItem<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
> = {
  version: 1;
  id: string;
  title: string;
  status: WorkItemStatus;
  stage: string;
  inputs: TInputs;
  artifacts: Partial<TArtifacts>;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type WorkItemLookup<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
> =
  | { status: "found"; item: WorkItem<TInputs, TArtifacts> }
  | { status: "missing" }
  | { status: "corrupt" };

export type CreateWorkItemOptions<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
> = {
  id?: string;
  title: string;
  stage: string;
  inputs: TInputs;
  schemas: WorkItemSchemas<TInputs, TArtifacts>;
};

export type WorkItemUpdate<
  TArtifacts extends Record<string, JsonValue>,
> = {
  stage?: string;
  status?: WorkItemStatus;
  artifacts?: Partial<TArtifacts>;
};

function workItemsDirectory(): string {
  return process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR || join(homedir(), ".software-factory", "work-items");
}

function recordPath(id: string): string {
  const validId = z.uuid().parse(id);
  return join(workItemsDirectory(), `${validId}.json`);
}

function validatePayload<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  inputs: unknown,
  artifacts: unknown,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): { inputs: TInputs; artifacts: Partial<TArtifacts> } {
  const parsedInputs = schemas.inputs.parse(inputs);
  const parsedArtifacts = jsonObjectSchema.parse(artifacts);
  const validatedArtifacts: Partial<TArtifacts> = {};
  for (const [name, value] of Object.entries(parsedArtifacts)) {
    const schema = schemas.artifacts[name as keyof TArtifacts];
    if (!schema) throw new Error(`Work item contains undeclared artifact "${name}"`);
    (validatedArtifacts as Record<string, JsonValue>)[name] = schema.parse(value) as JsonValue;
  }
  return { inputs: parsedInputs, artifacts: validatedArtifacts };
}

function decodeWorkItem<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  value: unknown,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): WorkItem<TInputs, TArtifacts> {
  const record = workItemRecordSchema.parse(value);
  const payload = validatePayload(record.inputs, record.artifacts, schemas);
  return { ...record, ...payload };
}

async function writeRecord(path: string, item: WorkItem<JsonObject, Record<string, JsonValue>>, createOnly = false): Promise<void> {
  const serialized = `${JSON.stringify(item, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > MAX_WORK_ITEM_BYTES) {
    throw new Error(`Work item exceeds the ${MAX_WORK_ITEM_BYTES}-byte limit`);
  }
  const directory = workItemsDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, serialized, { mode: 0o600, flag: "wx" });
    if (createOnly) await link(temporary, path);
    else await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Creates a private, versioned work item. Inputs and artifacts are persisted as JSON. */
export async function createWorkItem<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(options: CreateWorkItemOptions<TInputs, TArtifacts>): Promise<WorkItem<TInputs, TArtifacts>> {
  const payload = validatePayload(options.inputs, {}, options.schemas);
  const now = new Date().toISOString();
  const item = workItemRecordSchema.parse({
    version: 1,
    id: options.id ?? randomUUID(),
    title: options.title,
    status: "active",
    stage: options.stage,
    ...payload,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  }) as WorkItem<TInputs, TArtifacts>;
  await writeRecord(recordPath(item.id), item as WorkItem<JsonObject, Record<string, JsonValue>>, true);
  return item;
}

/** Loads a work item in another process and validates its inputs and artifacts against caller schemas. */
export async function readWorkItem<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(id: string, schemas: WorkItemSchemas<TInputs, TArtifacts>): Promise<WorkItemLookup<TInputs, TArtifacts>> {
  const path = recordPath(id);
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    throw error;
  }
  if (Buffer.byteLength(contents) > MAX_WORK_ITEM_BYTES) return { status: "corrupt" };
  try {
    return { status: "found", item: decodeWorkItem(JSON.parse(contents), schemas) };
  } catch {
    return { status: "corrupt" };
  }
}

/** Updates a work item's stage, status, or artifacts after validating the stored revision. */
export async function updateWorkItem<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  id: string,
  expectedRevision: number,
  update: WorkItemUpdate<TArtifacts>,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): Promise<WorkItem<TInputs, TArtifacts>> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error("Expected work-item revision must be a positive safe integer");
  }
  const path = recordPath(id);
  const lookup = await readWorkItem(id, schemas);
  if (lookup.status !== "found") throw new Error(`Cannot update work item ${lookup.status}`);
  if (lookup.item.revision !== expectedRevision) throw new Error("Work item revision conflict");
  const item = workItemRecordSchema.parse({
    ...lookup.item,
    ...update,
    stage: update.stage ?? lookup.item.stage,
    artifacts: { ...lookup.item.artifacts, ...update.artifacts },
    revision: lookup.item.revision + 1,
    updatedAt: new Date().toISOString(),
  });
  const decoded = decodeWorkItem(item, schemas);
  await writeRecord(path, decoded as WorkItem<JsonObject, Record<string, JsonValue>>);
  return decoded;
}
