import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
const MAX_JOURNAL_BYTES = 64 * 1024 * 1024;
const MAX_EVENT_BYTES = 16 * 1024;
const MAX_JOURNAL_EVENTS = 100_000;
const MAX_VALUE_DEPTH = 8;
const MAX_OBJECT_ENTRIES = 256;
const MAX_STRING_LENGTH = 4_096;
const eventTypes = ["stage.transition", "tool.invocation", "evidence.reference", "approval.requested", "approval.decided"] as const;
const eventSchema = z.object({
  version: z.literal(1),
  id: z.uuid(),
  workItemId: z.uuid(),
  sequence: z.number().int().positive(),
  occurredAt: z.iso.datetime(),
  type: z.enum(eventTypes),
  payload: z.record(z.string(), z.unknown()),
}).strict();
export type WorkItemRunEvent = z.infer<typeof eventSchema>;
export type WorkItemRunEventType = typeof eventTypes[number];

const fileLocks = new Map<string, Promise<void>>();
const journalPositions = new Map<string, { sequence: number; bytes: number }>();
const sensitiveKey = /(secret|token|password|credential|authorization|auth|cookie|private[_-]?key|api[_-]?key)/i;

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

function journalPath(workItemId: string): string {
  const id = z.uuid().parse(workItemId);
  const directory = resolve(process.env.SOFTWARE_FACTORY_RUN_JOURNAL_DIR ?? join(homedir(), ".software-factory", "run-journal"));
  return join(directory, `${id}.jsonl`);
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > MAX_VALUE_DEPTH) throw new Error("Run-journal payload exceeds the maximum nesting depth");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Run-journal payload numbers must be finite");
    return value;
  }
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) throw new Error("Run-journal payload string exceeds the size limit");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_OBJECT_ENTRIES) throw new Error("Run-journal payload collection exceeds the entry limit");
    return value.map((entry) => sanitize(entry, depth + 1));
  }
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Run-journal payload must contain only plain JSON values");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_OBJECT_ENTRIES) throw new Error("Run-journal payload collection exceeds the entry limit");
  const result: Record<string, unknown> = {};
  for (const [key, entry] of entries) {
    if (key.length > 128) throw new Error("Run-journal payload key exceeds the size limit");
    result[key] = sensitiveKey.test(key) ? "[REDACTED]" : sanitize(entry, depth + 1);
  }
  return result;
}

async function currentPosition(path: string, workItemId: string): Promise<{ sequence: number; bytes: number }> {
  const cached = journalPositions.get(path);
  if (cached) {
    let bytes: number;
    try {
      bytes = (await stat(path)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      bytes = 0;
    }
    if (bytes !== cached.bytes) throw new Error("Run journal changed outside this process; use one writer per work item");
    return cached;
  }
  let contents: string;
  try {
    if ((await stat(path)).size > MAX_JOURNAL_BYTES) throw new Error("Run journal exceeds the size limit");
    contents = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const empty = { sequence: 0, bytes: 0 };
      journalPositions.set(path, empty);
      return empty;
    }
    throw error;
  }
  if (Buffer.byteLength(contents) > MAX_JOURNAL_BYTES) throw new Error("Run journal exceeds the size limit");
  if (contents.length > 0 && !contents.endsWith("\n")) throw new Error("Run journal ends with an incomplete event");
  const lines = contents.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > MAX_JOURNAL_EVENTS) throw new Error("Run journal exceeds the event-count limit");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (Buffer.byteLength(line) > MAX_EVENT_BYTES) throw new Error(`Run-journal event ${index + 1} exceeds the size limit`);
    const event = eventSchema.parse(JSON.parse(line));
    if (event.workItemId !== workItemId || event.sequence !== index + 1) {
      throw new Error("Run journal item identity or sequence is corrupt");
    }
  }
  const position = { sequence: lines.length, bytes: Buffer.byteLength(contents) };
  journalPositions.set(path, position);
  return position;
}

/** Appends a bounded, redacted event to the durable per-work-item JSONL journal. */
export async function appendWorkItemRunEvent(
  workItemId: string,
  type: WorkItemRunEventType,
  payload: Record<string, unknown> = {},
): Promise<WorkItemRunEvent> {
  const path = journalPath(workItemId);
  const eventType = z.enum(eventTypes).parse(type);
  return withFileLock(path, async () => {
    const position = await currentPosition(path, workItemId);
    if (position.sequence >= MAX_JOURNAL_EVENTS) throw new Error("Run journal event-count limit reached");
    const sanitized = sanitize(payload);
    if (typeof sanitized !== "object" || sanitized === null || Array.isArray(sanitized)) {
      throw new Error("Run-journal event payload must be an object");
    }
    const event = eventSchema.parse({
      version: 1,
      id: randomUUID(),
      workItemId,
      sequence: position.sequence + 1,
      occurredAt: new Date().toISOString(),
      type: eventType,
      payload: sanitized,
    });
    const line = `${JSON.stringify(event)}\n`;
    const bytes = Buffer.byteLength(line);
    if (bytes > MAX_EVENT_BYTES) throw new Error("Run-journal event exceeds the per-event size limit");
    if (position.bytes + bytes > MAX_JOURNAL_BYTES) throw new Error("Run journal byte limit reached");
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const handle = await open(path, "a", 0o600);
    try {
      await handle.writeFile(line, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    const next = { sequence: event.sequence, bytes: position.bytes + bytes };
    journalPositions.set(path, next);
    return event;
  });
}

/** Returns validated journal events in append order for one work item. */
export async function readWorkItemRunEvents(workItemId: string): Promise<WorkItemRunEvent[]> {
  const path = journalPath(workItemId);
  return withFileLock(path, async () => {
    let contents: string;
    try {
      if ((await stat(path)).size > MAX_JOURNAL_BYTES) throw new Error("Run journal exceeds the size limit");
      contents = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    if (Buffer.byteLength(contents) > MAX_JOURNAL_BYTES) throw new Error("Run journal exceeds the size limit");
    if (contents.length > 0 && !contents.endsWith("\n")) throw new Error("Run journal ends with an incomplete event");
    const lines = contents.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.length > MAX_JOURNAL_EVENTS) throw new Error("Run journal exceeds the event-count limit");
    return lines.map((line, index) => {
      if (Buffer.byteLength(line) > MAX_EVENT_BYTES) {
        throw new Error(`Run-journal event ${index + 1} exceeds the size limit`);
      }
      const event = eventSchema.parse(JSON.parse(line));
      if (event.workItemId !== workItemId || event.sequence !== index + 1) {
        throw new Error(`Run journal event ${index + 1} has invalid item identity or ordering`);
      }
      return event;
    });
  });
}
