import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFactoryQueue } from "../src/workflow/queue.js";

const directories: string[] = [];
const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
after(async () => {
  if (previousRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function queueFixture(options: { maxConcurrentWorkers?: number; leaseMs?: number; maxAttempts?: number; retryDelayMs?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "metafac-queue-"));
  directories.push(directory);
  return { directory, queue: createFactoryQueue({ filePath: join(directory, "queue.json"), ...options }) };
}

function itemId(): string { return randomUUID(); }

test("queue deduplicates enqueue and enforces concurrency across callers", async () => {
  const { directory, queue } = await queueFixture({ maxConcurrentWorkers: 1 });
  const firstId = itemId();
  const secondId = itemId();
  const first = await queue.enqueue({ workItemId: firstId, idempotencyKey: "request-1" });
  const duplicate = await queue.enqueue({ workItemId: firstId, idempotencyKey: "request-1" });
  assert.equal(first.accepted, true);
  assert.equal(duplicate.accepted, false);
  assert.equal(duplicate.item.id, first.item.id);
  const incompatible = createFactoryQueue({ filePath: join(directory, "queue.json"), maxConcurrentWorkers: 2 });
  await assert.rejects(() => incompatible.get(first.item.id), /persisted queue configuration/);
  await assert.rejects(() => queue.enqueue({ workItemId: secondId, idempotencyKey: "request-1" }), /another work item/);
  await queue.enqueue({ workItemId: secondId, idempotencyKey: "request-2" });

  const claims = await Promise.all([queue.claim("worker-a"), queue.claim("worker-b")]);
  assert.equal(claims.filter(Boolean).length, 1);
  const claimed = claims.find((entry) => entry !== undefined)!;
  const reopened = createFactoryQueue({ filePath: join(directory, "queue.json"), maxConcurrentWorkers: 1 });
  assert.equal((await reopened.get(claimed.id))?.status, "running");
  await reopened.complete(claimed.id, claimed.lease!.token);
  const next = await queue.claim("worker-c");
  assert.ok(next);
  assert.notEqual(next.id, claimed.id);
});

test("expired leases are reclaimed with a new fencing token and stale workers cannot settle", async () => {
  let clock = new Date("2026-11-18T00:00:00.000Z");
  const directory = await mkdtemp(join(tmpdir(), "metafac-queue-expiry-"));
  directories.push(directory);
  const options = { filePath: join(directory, "queue.json"), leaseMs: 1_000, maxAttempts: 2 };
  const queue = createFactoryQueue(options, { now: () => clock });
  const item = await queue.enqueue({ workItemId: itemId(), idempotencyKey: "expire-me" });
  const first = await queue.claim("worker-a");
  assert.ok(first);
  clock = new Date(clock.getTime() + 1_001);
  const second = await queue.claim("worker-b");
  assert.ok(second);
  assert.equal(second.id, item.item.id);
  assert.equal(second.attempts, 2);
  assert.notEqual(second.lease!.token, first.lease!.token);
  await assert.rejects(() => queue.complete(first.id, first.lease!.token), /stale/);
  assert.equal((await queue.complete(second.id, second.lease!.token)).status, "succeeded");
});

test("heartbeat extends a lease; retry policy eventually makes failure terminal", async () => {
  let clock = new Date("2026-11-18T00:00:00.000Z");
  const directory = await mkdtemp(join(tmpdir(), "metafac-queue-retry-"));
  directories.push(directory);
  const queue = createFactoryQueue({ filePath: join(directory, "queue.json"), leaseMs: 1_000, maxAttempts: 2, retryDelayMs: 0 }, { now: () => clock });
  const enqueued = await queue.enqueue({ workItemId: itemId(), idempotencyKey: "retry-me" });
  const first = await queue.claim("worker-a");
  assert.ok(first);
  clock = new Date(clock.getTime() + 500);
  const heartbeat = await queue.heartbeat(first.id, first.lease!.token);
  clock = new Date(clock.getTime() + 600);
  assert.equal((await queue.get(first.id))?.status, "running");
  assert.ok(Date.parse(heartbeat.lease!.expiresAt) > clock.getTime());
  const retry = await queue.fail(first.id, heartbeat.lease!.token, true);
  assert.equal(retry.status, "queued");
  const second = await queue.claim("worker-b");
  assert.ok(second);
  const terminal = await queue.fail(second.id, second.lease!.token, true);
  assert.equal(terminal.status, "failed");
  assert.equal(await queue.claim("worker-c"), undefined);
  assert.equal((await queue.get(enqueued.item.id))?.attempts, 2);
});

test("queued cancellation is terminal and running cancellation waits for worker acknowledgement", async () => {
  const { queue } = await queueFixture({ maxConcurrentWorkers: 1 });
  const queued = await queue.enqueue({ workItemId: itemId(), idempotencyKey: "cancel-queued" });
  assert.equal((await queue.cancel(queued.item.id)).status, "cancelled");
  assert.equal(await queue.claim("worker-a"), undefined);

  const running = await queue.enqueue({ workItemId: itemId(), idempotencyKey: "cancel-running" });
  const claim = await queue.claim("worker-a");
  assert.ok(claim);
  const cancellation = await queue.cancel(running.item.id);
  assert.equal(cancellation.status, "running");
  assert.equal(cancellation.cancellationRequested, true);
  assert.equal((await queue.complete(claim.id, claim.lease!.token)).status, "cancelled");
});

test("queue refuses malformed persisted state and invalid policy bounds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "metafac-queue-corrupt-"));
  directories.push(directory);
  const filePath = join(directory, "queue.json");
  await writeFile(filePath, "{broken");
  const queue = createFactoryQueue({ filePath });
  await assert.rejects(() => queue.get(itemId()), /corrupt/);
  assert.throws(() => createFactoryQueue({ filePath, maxConcurrentWorkers: 0 }), /maxConcurrentWorkers/);
  assert.throws(() => createFactoryQueue({ filePath, maxAttempts: 0 }), /maxAttempts/);
});
