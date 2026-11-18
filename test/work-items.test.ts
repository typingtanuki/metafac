import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { createWorkItem, readWorkItem, updateWorkItem } from "../src/workflow/work-items.js";

const execFileAsync = promisify(execFile);
const previousDirectory = process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
const workItemsDirectory = await mkdtemp(resolve(tmpdir(), "metafac-work-items-"));
process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = workItemsDirectory;
after(async () => {
  if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
  else process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = previousDirectory;
  await rm(workItemsDirectory, { recursive: true, force: true });
});

const schemas = {
  inputs: z.object({ request: z.string().min(1), priority: z.number().int() }).strict(),
  artifacts: { plan: z.object({ files: z.array(z.string()) }).strict() },
};

test("work item resumes from persisted stage and validated artifacts in a fresh process", async () => {
  const created = await createWorkItem({
    title: "Implement feature",
    stage: "implementation",
    inputs: { request: "Add an endpoint", priority: 2 },
    schemas,
  });
  const updated = await updateWorkItem(created.id, created.revision, {
    stage: "review",
    artifacts: { plan: { files: ["src/handler.ts"] } },
  }, schemas);

  const moduleUrl = pathToFileURL(resolve("src/workflow/work-items.ts")).href;
  const script = `
    const { readWorkItem } = await import(${JSON.stringify(moduleUrl)});
    const { z } = await import("zod");
    const schemas = {
      inputs: z.object({ request: z.string().min(1), priority: z.number().int() }).strict(),
      artifacts: { plan: z.object({ files: z.array(z.string()) }).strict() },
    };
    console.log(JSON.stringify(await readWorkItem(${JSON.stringify(created.id)}, schemas)));
  `;
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script]);
  const loaded = JSON.parse(stdout) as Awaited<ReturnType<typeof readWorkItem<typeof schemas.inputs extends z.ZodType<infer T> ? T : never, { plan: { files: string[] } }>>>;
  assert.equal(loaded.status, "found");
  if (loaded.status !== "found") return;
  assert.equal(loaded.item.stage, "review");
  assert.deepEqual(loaded.item.inputs, updated.inputs);
  assert.deepEqual(loaded.item.artifacts, updated.artifacts);
  assert.equal(loaded.item.revision, 2);
});

test("work item lookup distinguishes missing and corrupt state and rejects invalid payload schemas", async () => {
  const missingId = "00000000-0000-4000-8000-000000000001";
  assert.deepEqual(await readWorkItem(missingId, schemas), { status: "missing" });
  await writeFile(resolve(workItemsDirectory, `${missingId}.json`), "{bad json");
  assert.deepEqual(await readWorkItem(missingId, schemas), { status: "corrupt" });

  const item = await createWorkItem({ title: "Validate", stage: "plan", inputs: { request: "Do work", priority: 2 }, schemas });
  const persisted = await updateWorkItem(item.id, item.revision, {
    artifacts: { plan: { files: ["stored.ts"] } },
  }, schemas);
  const invalidSchemas = { ...schemas, artifacts: { plan: z.object({ required: z.string() }).strict() } } as unknown as typeof schemas;
  assert.deepEqual(await readWorkItem(persisted.id, invalidSchemas), { status: "corrupt" });
  await assert.rejects(() => updateWorkItem(persisted.id, persisted.revision, {
    stage: "review",
  }, invalidSchemas));
});

test("work item updates require the current revision and an allowlisted artifact schema", async () => {
  const item = await createWorkItem({ title: "Revision", stage: "plan", inputs: { request: "Do work", priority: 1 }, schemas });
  const updated = await updateWorkItem(item.id, 1, { stage: "build" }, schemas);
  assert.equal(updated.revision, 2);
  await assert.rejects(() => updateWorkItem(item.id, 1, { stage: "review" }, schemas), /revision conflict/);
  await assert.rejects(() => updateWorkItem(item.id, 2, {
    artifacts: { undeclared: { value: true } },
  } as never, schemas), /undeclared artifact/);
  assert.equal((await readWorkItem(item.id, schemas)).status, "found");
});

test("work item creation refuses duplicate IDs and malformed identifiers", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  const options = { id, title: "Unique", stage: "start", inputs: { request: "Do work", priority: 0 }, schemas };
  await createWorkItem(options);
  await assert.rejects(() => createWorkItem(options));
  await assert.rejects(() => readWorkItem("../../outside", schemas));
});
