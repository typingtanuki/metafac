import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_ITEMS = 10_000;
const leaseSchema = z.object({ workerId: z.string().min(1).max(200), token: z.uuid(), expiresAt: z.iso.datetime() }).strict();
const queueItemSchema = z.object({
  id: z.uuid(),
  workItemId: z.uuid(),
  idempotencyKey: z.string().min(1).max(500),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  attempts: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  availableAt: z.iso.datetime(),
  cancellationRequested: z.boolean(),
  lease: leaseSchema.optional(),
}).strict();
const queueSettingsSchema = z.object({
  maxConcurrentWorkers: z.number().int().positive(),
  leaseMs: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
  retryDelayMs: z.number().int().nonnegative(),
}).strict();
const queueStateSchema = z.object({ version: z.literal(1), settings: queueSettingsSchema, items: z.array(queueItemSchema).max(MAX_QUEUE_ITEMS) }).strict();
type QueueState = z.infer<typeof queueStateSchema>;
export type FactoryQueueItem = z.infer<typeof queueItemSchema>;

export type FactoryQueueOptions = {
  filePath?: string;
  maxConcurrentWorkers?: number;
  leaseMs?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
};
export type FactoryQueueRuntime = { now?: () => Date };
export type FactoryQueueClient = {
  enqueue(input: { workItemId: string; idempotencyKey: string }): Promise<{ accepted: boolean; item: FactoryQueueItem }>;
  claim(workerId: string): Promise<FactoryQueueItem | undefined>;
  heartbeat(itemId: string, leaseToken: string): Promise<FactoryQueueItem>;
  complete(itemId: string, leaseToken: string): Promise<FactoryQueueItem>;
  fail(itemId: string, leaseToken: string, retryable: boolean): Promise<FactoryQueueItem>;
  cancel(itemId: string): Promise<FactoryQueueItem>;
  get(itemId: string): Promise<FactoryQueueItem | undefined>;
  list(): Promise<readonly FactoryQueueItem[]>;
};

const fileLocks = new Map<string, Promise<void>>();
async function withFileLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const previous = fileLocks.get(path) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveLock) => { release = resolveLock; });
  fileLocks.set(path, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (fileLocks.get(path) === current) fileLocks.delete(path);
  }
}

function statePath(options: FactoryQueueOptions): string {
  return resolve(options.filePath ?? process.env.SOFTWARE_FACTORY_QUEUE_FILE ?? `${homedir()}/.software-factory/queue.json`);
}
function timestamp(now: () => Date): string {
  const value = now();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error("Queue clock returned an invalid date");
  return value.toISOString();
}
async function loadState(path: string, settings: z.infer<typeof queueSettingsSchema>): Promise<QueueState> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, settings, items: [] };
    throw new Error("Factory queue state is unavailable", { cause: error });
  }
  if (Buffer.byteLength(contents) > MAX_QUEUE_BYTES) throw new Error("Factory queue file exceeds the size limit");
  let state: QueueState;
  try {
    state = queueStateSchema.parse(JSON.parse(contents));
  } catch (error) {
    throw new Error("Factory queue state is corrupt", { cause: error });
  }
  if (JSON.stringify(state.settings) !== JSON.stringify(settings)) {
    throw new Error("Factory queue options do not match the persisted queue configuration");
  }
  return state;
}
async function saveState(path: string, state: QueueState): Promise<void> {
  const contents = `${JSON.stringify(state, null, 2)}\n`;
  if (Buffer.byteLength(contents) > MAX_QUEUE_BYTES) throw new Error("Factory queue file exceeds the size limit");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Creates a durable single-process queue; handlers must treat expired work as potentially still running. */
export function createFactoryQueue(options: FactoryQueueOptions = {}, runtime: FactoryQueueRuntime = {}): FactoryQueueClient {
  const path = statePath(options);
  const maxConcurrentWorkers = options.maxConcurrentWorkers ?? 1;
  const leaseMs = options.leaseMs ?? 30_000;
  const maxAttempts = options.maxAttempts ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 1_000;
  const settings = { maxConcurrentWorkers, leaseMs, maxAttempts, retryDelayMs };
  const now = runtime.now ?? (() => new Date());
  if (!Number.isSafeInteger(maxConcurrentWorkers) || maxConcurrentWorkers < 1 || maxConcurrentWorkers > 1_000) throw new Error("maxConcurrentWorkers must be between 1 and 1000");
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 86_400_000) throw new Error("leaseMs must be between 1000 and 86400000");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) throw new Error("maxAttempts must be between 1 and 100");
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 86_400_000) throw new Error("retryDelayMs must be between 0 and 86400000");

  const mutate = <T>(operation: (state: QueueState, instant: Date) => Promise<{ result: T; changed: boolean }>): Promise<T> => withFileLock(path, async () => {
    const state = await loadState(path, settings);
    const instant = new Date(timestamp(now));
    const { result, changed } = await operation(state, instant);
    if (changed) await saveState(path, state);
    return result;
  });

  function itemFor(state: QueueState, id: string): FactoryQueueItem {
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) throw new Error("Factory queue item was not found");
    return item;
  }
  function recoverExpired(state: QueueState, instant: Date): boolean {
    let changed = false;
    for (const item of state.items) {
      if (item.status !== "running" || !item.lease || Date.parse(item.lease.expiresAt) > instant.getTime()) continue;
      item.lease = undefined;
      if (item.cancellationRequested) item.status = "cancelled";
      else if (item.attempts >= maxAttempts) item.status = "failed";
      else {
        item.status = "queued";
        item.availableAt = instant.toISOString();
      }
      changed = true;
    }
    return changed;
  }
  function activeLeases(state: QueueState): number {
    return state.items.filter((item) => item.status === "running" && item.lease).length;
  }
  function ownedLease(state: QueueState, id: string, token: string, instant: Date): FactoryQueueItem {
    const item = itemFor(state, z.uuid().parse(id));
    const parsedToken = z.uuid().parse(token);
    if (item.status !== "running" || !item.lease || item.lease.token !== parsedToken) throw new Error("Factory queue lease is stale or not owned by this worker");
    if (Date.parse(item.lease.expiresAt) <= instant.getTime()) throw new Error("Factory queue lease has expired");
    return item;
  }

  return {
    async enqueue(input) {
      const workItemId = z.uuid().parse(input.workItemId);
      const idempotencyKey = z.string().trim().min(1).max(500).parse(input.idempotencyKey);
      return mutate<{ accepted: boolean; item: FactoryQueueItem }>(async (state, instant) => {
        const existing = state.items.find((item) => item.idempotencyKey === idempotencyKey);
        if (existing) {
          if (existing.workItemId !== workItemId) throw new Error("Factory queue idempotency key is already bound to another work item");
          return { result: { accepted: false, item: existing }, changed: false };
        }
        if (state.items.length >= MAX_QUEUE_ITEMS) throw new Error("Factory queue has reached its item limit");
        const createdAt = instant.toISOString();
        const item = queueItemSchema.parse({ id: randomUUID(), workItemId, idempotencyKey, status: "queued", attempts: 0, createdAt, availableAt: createdAt, cancellationRequested: false });
        state.items.push(item);
        return { result: { accepted: true, item }, changed: true };
      });
    },
    async claim(workerId) {
      const validWorker = z.string().trim().min(1).max(200).parse(workerId);
      return mutate(async (state, instant) => {
        const changed = recoverExpired(state, instant);
        if (activeLeases(state) >= maxConcurrentWorkers) return { result: undefined, changed };
        const item = state.items.find((candidate) => candidate.status === "queued" && Date.parse(candidate.availableAt) <= instant.getTime());
        if (!item) return { result: undefined, changed };
        item.status = "running";
        item.attempts += 1;
        item.lease = { workerId: validWorker, token: randomUUID(), expiresAt: new Date(instant.getTime() + leaseMs).toISOString() };
        return { result: item, changed: true };
      });
    },
    async heartbeat(id, token) {
      return mutate(async (state, instant) => {
        const item = ownedLease(state, id, token, instant);
        item.lease!.expiresAt = new Date(instant.getTime() + leaseMs).toISOString();
        return { result: item, changed: true };
      });
    },
    async complete(id, token) {
      return mutate(async (state, instant) => {
        const item = ownedLease(state, id, token, instant);
        item.status = item.cancellationRequested ? "cancelled" : "succeeded";
        item.lease = undefined;
        return { result: item, changed: true };
      });
    },
    async fail(id, token, retryable) {
      const retry = z.boolean().parse(retryable);
      return mutate(async (state, instant) => {
        const item = ownedLease(state, id, token, instant);
        item.lease = undefined;
        if (item.cancellationRequested) item.status = "cancelled";
        else if (retry && item.attempts < maxAttempts) {
          item.status = "queued";
          item.availableAt = new Date(instant.getTime() + retryDelayMs).toISOString();
        } else item.status = "failed";
        return { result: item, changed: true };
      });
    },
    async cancel(id) {
      return mutate(async (state) => {
        const item = itemFor(state, z.uuid().parse(id));
        if (item.status === "queued") item.status = "cancelled";
        else if (item.status === "running") item.cancellationRequested = true;
        return { result: item, changed: true };
      });
    },
    async get(id) {
      return mutate(async (state, instant) => {
        const changed = recoverExpired(state, instant);
        return { result: state.items.find((item) => item.id === z.uuid().parse(id)), changed };
      });
    },
    async list() {
      return withFileLock(path, async () => {
        const state = await loadState(path, settings);
        return Object.freeze(state.items.map((item) => Object.freeze({ ...item, lease: item.lease ? Object.freeze({ ...item.lease }) : undefined })));
      });
    },
  };
}
