import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  createWorkItem,
  decideWorkItemApproval,
  readWorkItem,
  requestWorkItemApproval,
  updateWorkItem,
} from "../src/workflow/work-items.js";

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
  const legacyId = "00000000-0000-4000-8000-000000000003";
  const timestamp = "2026-01-01T00:00:00.000Z";
  await writeFile(resolve(workItemsDirectory, `${legacyId}.json`), JSON.stringify({
    version: 1,
    id: legacyId,
    title: "Legacy work item",
    status: "active",
    stage: "plan",
    inputs: { request: "Legacy", priority: 1 },
    artifacts: {},
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  const legacy = await readWorkItem(legacyId, schemas);
  assert.equal(legacy.status, "found");
  if (legacy.status === "found") assert.deepEqual(legacy.item.approvals, []);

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

test("stage schemas reject undeclared lifecycle stages before persistence and detect malformed artifacts", async () => {
  const stageSchemas = { ...schemas, stage: z.enum(["plan", "build"]) };
  await assert.rejects(() => createWorkItem({
    title: "Invalid stage",
    stage: "publish",
    inputs: { request: "Do work", priority: 1 },
    schemas: stageSchemas,
  }), /Invalid option/);
  const item = await createWorkItem({
    title: "Typed artifacts",
    stage: "plan",
    inputs: { request: "Do work", priority: 1 },
    schemas: stageSchemas,
  });
  await assert.rejects(() => updateWorkItem(item.id, item.revision, {
    artifacts: { plan: { files: [1] } },
  } as never, stageSchemas), /expected string/);
});

test("pending approval survives a process restart with its exact revision and evidence", async () => {
  const item = await createWorkItem({
    title: "Review change",
    stage: "review",
    inputs: { request: "Review this change", priority: 1 },
    schemas,
  });
  const pending = await requestWorkItemApproval(item.id, item.revision, {
    evidenceDigest: "a".repeat(64),
    requestedBy: "factory",
  }, schemas);
  assert.equal(pending.status, "paused");
  assert.equal(pending.approvals[0]?.status, "pending");
  assert.equal(pending.approvals[0]?.boundRevision, pending.revision);

  const moduleUrl = pathToFileURL(resolve("src/workflow/work-items.ts")).href;
  const script = `
    const { readWorkItem } = await import(${JSON.stringify(moduleUrl)});
    const { z } = await import("zod");
    const schemas = {
      inputs: z.object({ request: z.string().min(1), priority: z.number().int() }).strict(),
      artifacts: { plan: z.object({ files: z.array(z.string()) }).strict() },
    };
    console.log(JSON.stringify(await readWorkItem(${JSON.stringify(item.id)}, schemas)));
  `;
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script]);
  const loaded = JSON.parse(stdout) as Awaited<ReturnType<typeof readWorkItem<typeof schemas.inputs extends z.ZodType<infer T> ? T : never, { plan: { files: string[] } }>>>;
  assert.equal(loaded.status, "found");
  if (loaded.status !== "found") return;
  assert.equal(loaded.item.status, "paused");
  assert.deepEqual(loaded.item.approvals, pending.approvals);
});

test("approval refuses stale work-item revisions and resumes only matching evidence", async () => {
  const item = await createWorkItem({
    title: "Approve artifact",
    stage: "review",
    inputs: { request: "Review artifact", priority: 1 },
    schemas,
  });
  const pending = await requestWorkItemApproval(item.id, item.revision, {
    evidenceDigest: "a".repeat(64),
  }, schemas);
  const firstApproval = pending.approvals[0];
  assert.ok(firstApproval);
  if (firstApproval.status !== "pending") return;

  await assert.rejects(
    updateWorkItem(item.id, pending.revision, { status: "active" }, schemas),
    /must be explicitly decided/,
  );
  const changed = await updateWorkItem(item.id, pending.revision, {
    artifacts: { plan: { files: ["changed.ts"] } },
  }, schemas);
  await assert.rejects(
    decideWorkItemApproval(item.id, pending.revision, {
      approvalId: firstApproval.id,
      evidenceDigest: firstApproval.evidenceDigest,
      decision: "approved",
      decidedBy: "reviewer",
    }, schemas),
    /revision conflict/,
  );
  const renewed = await requestWorkItemApproval(item.id, changed.revision, {
    evidenceDigest: "b".repeat(64),
  }, schemas);
  const latest = renewed.approvals.at(-1);
  assert.ok(latest);
  if (latest.status !== "pending") return;
  assert.equal(renewed.approvals[0]?.status, "superseded");
  await assert.rejects(
    decideWorkItemApproval(item.id, renewed.revision, {
      approvalId: latest.id,
      evidenceDigest: "a".repeat(64),
      decision: "approved",
      decidedBy: "reviewer",
    }, schemas),
    /evidence digest does not match/,
  );
  const approved = await decideWorkItemApproval(item.id, renewed.revision, {
    approvalId: latest.id,
    evidenceDigest: latest.evidenceDigest,
    decision: "approved",
    decidedBy: "reviewer",
  }, schemas);
  assert.equal(approved.status, "active");
  assert.equal(approved.revision, renewed.revision + 1);
  assert.equal(approved.approvals.at(-1)?.status, "approved");
});

test("rejection fails the paused work item and cannot be replayed", async () => {
  const item = await createWorkItem({
    title: "Reject artifact",
    stage: "review",
    inputs: { request: "Review artifact", priority: 1 },
    schemas,
  });
  const pending = await requestWorkItemApproval(item.id, item.revision, {
    evidenceDigest: "c".repeat(64),
  }, schemas);
  const approval = pending.approvals.at(-1);
  assert.ok(approval);
  if (approval.status !== "pending") return;
  const rejected = await decideWorkItemApproval(item.id, pending.revision, {
    approvalId: approval.id,
    evidenceDigest: approval.evidenceDigest,
    decision: "rejected",
    decidedBy: "reviewer",
  }, schemas);
  assert.equal(rejected.status, "failed");
  await assert.rejects(
    decideWorkItemApproval(item.id, pending.revision, {
      approvalId: approval.id,
      evidenceDigest: approval.evidenceDigest,
      decision: "approved",
      decidedBy: "reviewer",
    }, schemas),
    /revision conflict/,
  );
});
