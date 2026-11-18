import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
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
const approvalRequestSchema = z.object({
  id: z.uuid(),
  status: z.literal("pending"),
  evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  boundRevision: z.number().int().positive(),
  requestedAt: z.iso.datetime(),
  requestedBy: z.string().trim().min(1).max(200).optional(),
}).strict();
const approvalDecisionSchema = z.object({
  decidedAt: z.iso.datetime(),
  decidedBy: z.string().trim().min(1).max(200),
}).strict();
const approvalSchema = z.discriminatedUnion("status", [
  approvalRequestSchema,
  z.object({
    id: z.uuid(),
    status: z.enum(["approved", "rejected"]),
    evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    boundRevision: z.number().int().positive(),
    requestedAt: z.iso.datetime(),
    requestedBy: z.string().trim().min(1).max(200).optional(),
    decision: approvalDecisionSchema,
  }).strict(),
  z.object({
    id: z.uuid(),
    status: z.literal("superseded"),
    evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    boundRevision: z.number().int().positive(),
    requestedAt: z.iso.datetime(),
    requestedBy: z.string().trim().min(1).max(200).optional(),
    supersededAt: z.iso.datetime(),
  }).strict(),
]);
const workItemRecordSchema = z.object({
  version: z.literal(1),
  id: z.uuid(),
  title: z.string().trim().min(1).max(300),
  status: z.enum(["active", "paused", "completed", "failed"]),
  stage: z.string().trim().min(1).max(200),
  inputs: jsonObjectSchema,
  artifacts: jsonObjectSchema,
  approvals: z.array(approvalSchema).max(100).default([]),
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();

export type WorkItemJsonValue = null | boolean | number | string | WorkItemJsonValue[] | { [key: string]: WorkItemJsonValue };
type JsonValue = WorkItemJsonValue;
type JsonObject = Record<string, JsonValue>;
type WorkItemStatus = "active" | "paused" | "completed" | "failed";

export type WorkItemApproval = z.infer<typeof approvalSchema>;

export type RequestWorkItemApprovalOptions = {
  evidenceDigest: string;
  requestedBy?: string;
};

export type DecideWorkItemApprovalOptions = {
  approvalId: string;
  evidenceDigest: string;
  decision: "approved" | "rejected";
  decidedBy: string;
};

export type WorkItemSchemas<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
> = {
  inputs: z.ZodType<TInputs>;
  artifacts: { [K in keyof TArtifacts]: z.ZodType<TArtifacts[K]> };
  stage?: z.ZodType<string>;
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
  approvals: WorkItemApproval[];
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
  if (schemas.stage) record.stage = schemas.stage.parse(record.stage);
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
  const stage = options.schemas.stage?.parse(options.stage) ?? options.stage;
  const now = new Date().toISOString();
  const payload = validatePayload(options.inputs, {}, options.schemas);
  const item = workItemRecordSchema.parse({
    version: 1,
    id: options.id ?? randomUUID(),
    title: options.title,
    status: "active",
    stage,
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

/** Lists validated persisted work items without changing their state. */
export async function listWorkItems<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(schemas: WorkItemSchemas<TInputs, TArtifacts>): Promise<readonly WorkItemLookup<TInputs, TArtifacts>[]> {
  let names: string[];
  try {
    names = await readdir(workItemsDirectory());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze([]);
    throw error;
  }
  const ids = names.filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name)).map((name) => name.slice(0, -5));
  const records = await Promise.all(ids.map((id) => readWorkItem(id, schemas)));
  return Object.freeze(records);
}

type InternalWorkItemUpdate<TArtifacts extends Record<string, JsonValue>> = {
  update: WorkItemUpdate<TArtifacts>;
  approvals?: WorkItemApproval[];
};

async function updateWorkItemRecord<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  id: string,
  expectedRevision: number,
  change: InternalWorkItemUpdate<TArtifacts>,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): Promise<WorkItem<TInputs, TArtifacts>> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new Error("Expected work-item revision must be a positive safe integer");
  }
  const path = recordPath(id);
  const lookup = await readWorkItem(id, schemas);
  if (lookup.status !== "found") throw new Error(`Cannot update work item ${lookup.status}`);
  if (lookup.item.revision !== expectedRevision) throw new Error("Work item revision conflict");
  const { update } = change;
  const item = workItemRecordSchema.parse({
    ...lookup.item,
    ...update,
    ...(change.approvals === undefined ? {} : { approvals: change.approvals }),
    stage: update.stage ?? lookup.item.stage,
    artifacts: { ...lookup.item.artifacts, ...update.artifacts },
    revision: lookup.item.revision + 1,
    updatedAt: new Date().toISOString(),
  });
  const decoded = decodeWorkItem(item, schemas);
  await writeRecord(path, decoded as WorkItem<JsonObject, Record<string, JsonValue>>);
  return decoded;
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
  const lookup = await readWorkItem(id, schemas);
  if (lookup.status !== "found") throw new Error(`Cannot update work item ${lookup.status}`);
  const latestApproval = lookup.item.approvals.at(-1);
  if (latestApproval?.status === "pending" && update.status === "active") {
    throw new Error("A pending work-item approval must be explicitly decided before resuming");
  }
  return updateWorkItemRecord(id, expectedRevision, { update }, schemas);
}

/** Persists a pause bound to the next work-item revision and exact evidence digest. */
export async function requestWorkItemApproval<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  id: string,
  expectedRevision: number,
  request: RequestWorkItemApprovalOptions,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): Promise<WorkItem<TInputs, TArtifacts>> {
  const evidenceDigest = z.string().regex(/^[a-f0-9]{64}$/).parse(request.evidenceDigest);
  const requestedBy = request.requestedBy === undefined
    ? undefined
    : z.string().trim().min(1).max(200).parse(request.requestedBy);
  const lookup = await readWorkItem(id, schemas);
  if (lookup.status !== "found") throw new Error(`Cannot update work item ${lookup.status}`);
  if (lookup.item.revision !== expectedRevision) throw new Error("Work item revision conflict");
  if (lookup.item.status !== "active" && lookup.item.status !== "paused") {
    throw new Error(`Cannot request approval for a ${lookup.item.status} work item`);
  }
  const latestApproval = lookup.item.approvals.at(-1);
  if (latestApproval?.status === "pending" && latestApproval.boundRevision === expectedRevision) {
    throw new Error("Work item already has a pending approval for this revision");
  }
  if (lookup.item.approvals.length >= 100) throw new Error("Work item approval history limit reached");
  const approvals = [...lookup.item.approvals];
  const requestedAt = new Date().toISOString();
  if (latestApproval?.status === "pending") {
    approvals[approvals.length - 1] = { ...latestApproval, status: "superseded", supersededAt: requestedAt };
  }
  const approval: WorkItemApproval = {
    id: randomUUID(),
    status: "pending",
    evidenceDigest,
    boundRevision: expectedRevision + 1,
    requestedAt,
    ...(requestedBy === undefined ? {} : { requestedBy }),
  };
  return updateWorkItemRecord(id, expectedRevision, {
    update: { status: "paused" },
    approvals: [...approvals, approval],
  }, schemas);
}

/** Approves or rejects only the still-current paused revision and matching evidence. */
export async function decideWorkItemApproval<
  TInputs extends JsonObject,
  TArtifacts extends Record<string, JsonValue>,
>(
  id: string,
  expectedRevision: number,
  decision: DecideWorkItemApprovalOptions,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
): Promise<WorkItem<TInputs, TArtifacts>> {
  const approvalId = z.uuid().parse(decision.approvalId);
  const evidenceDigest = z.string().regex(/^[a-f0-9]{64}$/).parse(decision.evidenceDigest);
  const decidedBy = z.string().trim().min(1).max(200).parse(decision.decidedBy);
  const lookup = await readWorkItem(id, schemas);
  if (lookup.status !== "found") throw new Error(`Cannot update work item ${lookup.status}`);
  if (lookup.item.revision !== expectedRevision) throw new Error("Work item revision conflict");
  const approvals = [...lookup.item.approvals];
  const pending = approvals.at(-1);
  if (!pending || pending.status !== "pending" || pending.id !== approvalId ||
    pending.boundRevision !== expectedRevision || lookup.item.status !== "paused") {
    throw new Error("Approval is stale or no longer pending for this work-item revision");
  }
  if (pending.evidenceDigest !== evidenceDigest) {
    throw new Error("Approval evidence digest does not match the pending request");
  }
  approvals[approvals.length - 1] = {
    ...pending,
    status: decision.decision,
    decision: { decidedAt: new Date().toISOString(), decidedBy },
  };
  return updateWorkItemRecord(id, expectedRevision, {
    update: { status: decision.decision === "approved" ? "active" : "failed" },
    approvals,
  }, schemas);
}
