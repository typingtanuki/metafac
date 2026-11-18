import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendWorkItemRunEvent, readWorkItemRunEvents } from "../src/workflow/run-journal.js";

const previousDirectory = process.env.SOFTWARE_FACTORY_RUN_JOURNAL_DIR;
const journalDirectory = await mkdtemp(join(tmpdir(), "metafac-run-journal-"));
process.env.SOFTWARE_FACTORY_RUN_JOURNAL_DIR = journalDirectory;
after(async () => {
  if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUN_JOURNAL_DIR;
  else process.env.SOFTWARE_FACTORY_RUN_JOURNAL_DIR = previousDirectory;
  await rm(journalDirectory, { recursive: true, force: true });
});

const workItemId = "123e4567-e89b-42d3-a456-426614174000";

test("journal appends ordered events and supports concurrent calls in one process", async () => {
  assert.deepEqual(await readWorkItemRunEvents(workItemId), []);
  const first = await appendWorkItemRunEvent(workItemId, "stage.transition", { from: "plan", to: "build" });
  const concurrent = await Promise.all(Array.from({ length: 20 }, (_, index) =>
    appendWorkItemRunEvent(workItemId, "tool.invocation", { tool: `test-${index}` }),
  ));
  const events = await readWorkItemRunEvents(workItemId);
  assert.equal(first.sequence, 1);
  assert.equal(events.length, 21);
  assert.deepEqual(events.map((event) => event.sequence), Array.from({ length: 21 }, (_, index) => index + 1));
  assert.deepEqual(concurrent.map((event) => event.sequence).sort((left, right) => left - right),
    Array.from({ length: 20 }, (_, index) => index + 2));
});

test("journal redacts sensitive fields recursively and bounds payloads", async () => {
  const event = await appendWorkItemRunEvent(workItemId, "evidence.reference", {
    artifact: { sha256: "abc", apiToken: "secret", nested: { credentials: "hidden", ok: true } },
  });
  assert.deepEqual(event.payload, {
    artifact: { sha256: "abc", apiToken: "[REDACTED]", nested: { credentials: "[REDACTED]", ok: true } },
  });
  const contents = await readFile(join(journalDirectory, `${workItemId}.jsonl`), "utf8");
  assert.equal(contents.includes("secret"), false);
  assert.equal(contents.includes("hidden"), false);
  await assert.rejects(
    appendWorkItemRunEvent(workItemId, "tool.invocation", { output: "x".repeat(4_097) }),
    /string exceeds the size limit/,
  );
  await assert.rejects(
    appendWorkItemRunEvent(workItemId, "tool.invocation", { output: "x".repeat(4_000), detail: "y".repeat(4_000), more: "z".repeat(4_000), extra: "w".repeat(4_000), fifth: "v".repeat(4_000) }),
    /per-event size limit/,
  );
  assert.equal((await readWorkItemRunEvents(workItemId)).length, 22);
});

test("journal rejects invalid IDs and event types before writing", async () => {
  await assert.rejects(appendWorkItemRunEvent("../../escape", "stage.transition"));
  await assert.rejects(appendWorkItemRunEvent(workItemId, "arbitrary" as never));
});
