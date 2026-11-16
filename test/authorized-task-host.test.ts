import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import { createAuthorizedTaskHost } from "../examples/authorized-task-host.js";

test("host validates request and authorizes fixed scope before dispatch", async () => {
  const calls: unknown[] = [];
  const host = await createAuthorizedTaskHost({
    repositoryPath: ".", policyTimeoutMs: 100,
    authorize: async (proposal) => { calls.push(proposal); return "allow"; },
    execute: async (operation, options) => { calls.push({ operation, ...options }); return { id: "task-1", title: options.title!, status: "open" }; },
  });
  const result = await host({ title: "A task", description: "Details" });
  assert.equal(result.id, "task-1");
  const repositoryPath = await realpath(".");
  assert.deepEqual(calls, [
    { operation: "create", effect: "local-write", repositoryPath, title: "A task", description: "Details" },
    { operation: "create", provider: "beads", repositoryPath, title: "A task", description: "Details" },
  ]);
  await assert.rejects(host({ title: "A task", description: "", provider: "jira" }));
  assert.equal(calls.length, 2);
});

test("denial, unknown, policy errors, and timeout never dispatch", async () => {
  for (const authorize of [async () => "deny" as const, async () => "unknown" as const, async () => { throw new Error("policy failure"); }, () => Promise.race<never>([])]) {
    let dispatched = false;
    const host = await createAuthorizedTaskHost({ repositoryPath: ".", policyTimeoutMs: 10, authorize, execute: async () => { dispatched = true; return { id: "x", title: "x", status: "open" }; } });
    await assert.rejects(host({ title: "Task", description: "" }));
    assert.equal(dispatched, false);
  }
});
