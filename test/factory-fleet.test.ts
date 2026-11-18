import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createFactoryQueue } from "../src/workflow/queue.js";
import { readFactoryFleet } from "../src/workflow/fleet.js";
import { createWorkItem, requestWorkItemApproval } from "../src/workflow/work-items.js";

const root = await mkdtemp(join(tmpdir(), "metafac-fleet-"));
const previousQueue = process.env.SOFTWARE_FACTORY_QUEUE_FILE;
const previousItems = process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
process.env.SOFTWARE_FACTORY_QUEUE_FILE = join(root, "queue.json");
process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = join(root, "items");
const queue = createFactoryQueue({ filePath: process.env.SOFTWARE_FACTORY_QUEUE_FILE });
const schemas = { inputs: z.object({ request: z.string() }), artifacts: {} };
after(async () => {
  if (previousQueue === undefined) delete process.env.SOFTWARE_FACTORY_QUEUE_FILE;
  else process.env.SOFTWARE_FACTORY_QUEUE_FILE = previousQueue;
  if (previousItems === undefined) delete process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
  else process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = previousItems;
  await rm(root, { recursive: true, force: true });
});

test("fleet view reports persisted queue, manual approval, stale lease, and unknown records without mutating", async () => {
  const pending = await createWorkItem({ title: "Approval", stage: "release", inputs: { request: "approve" }, schemas });
  await requestWorkItemApproval(pending.id, pending.revision, { evidenceDigest: "a".repeat(64) }, schemas);
  const runningItem = await createWorkItem({ title: "Worker", stage: "test", inputs: { request: "run" }, schemas });
  await queue.enqueue({ workItemId: runningItem.id, idempotencyKey: "running" });
  const claim = await queue.claim("worker");
  assert.ok(claim);
  const waiting = await createWorkItem({ title: "Waiting", stage: "build", inputs: { request: "wait" }, schemas });
  const queued = await queue.enqueue({ workItemId: waiting.id, idempotencyKey: "waiting" });
  const instant = new Date(Date.parse(claim.lease!.expiresAt) + 1);
  const entries = await readFactoryFleet(queue, schemas, instant);
  assert.equal(entries.find((entry) => entry.workItemId === pending.id)?.status, "manual");
  const queuedView = entries.find((entry) => entry.workItemId === waiting.id);
  assert.equal(queuedView?.status, "queued");
  assert.equal(queued.item.status, "queued");
  const stale = entries.find((entry) => entry.workItemId === runningItem.id);
  assert.equal(stale?.status, "unknown");
  assert.equal(stale?.stale, true);
  assert.equal((await queue.get(claim.id))?.status, "running");
});
