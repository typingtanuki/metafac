import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFeatureTaskActions } from "../src/workflow/actions/feature-task-tracker.js";
import { TASK_TRACKER_CLOSED, TASK_TRACKER_ID, TASK_TRACKER_PROVIDER } from "../src/workflow/metadata.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

function context(repositoryPath: string): WorkflowContext {
  return {
    id: "run", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [],
    metadata: new Map([[TASK_TRACKER_PROVIDER, "jira"], ["repositoryPath", repositoryPath], ["featurePrompt", "Add feature"]]),
  };
}

test("feature task lifecycle uses the configured provider and checkpoints the created ID", async () => {
  const path = await mkdtemp(join(tmpdir(), "factory-feature-task-"));
  const oldUrl = process.env.JIRA_URL; const oldEmail = process.env.JIRA_EMAIL; const oldToken = process.env.JIRA_API_TOKEN;
  process.env.JIRA_URL = "https://jira.example.test"; process.env.JIRA_EMAIL = "agent@example.test"; process.env.JIRA_API_TOKEN = "test-token";
  try {
    await writeFile(join(path, ".software-factory.json"), JSON.stringify({ taskTracker: { provider: "jira", jiraUrl: "https://jira.example.test", jiraProject: "OPS" } }));
    const requests: Array<{ method: string; url: string }> = [];
    let created = false;
    const runtime = { request: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); const method = init?.method ?? "GET"; requests.push({ method, url });
      if (url.includes("/search?")) return Response.json({ issues: created ? [{ key: "OPS-5", fields: { summary: "Add feature", status: { name: "Open" } } }] : [] });
      if (method === "POST" && url.endsWith("/issue")) { created = true; return Response.json({ key: "OPS-5" }, { status: 201 }); }
      if (url.includes("/transitions") && method === "GET") return Response.json({ transitions: [{ id: "done", name: "Done" }] });
      if (method === "POST") return new Response(null, { status: 204 });
      return Response.json({ key: "OPS-5", fields: { summary: "Add feature", status: { name: "Open" } } });
    } };
    const actions = createFeatureTaskActions(runtime);
    const ctx = context(path);
    await invokeAction(actions.createFeatureTaskAction, {}, ctx);
    await invokeAction(actions.createFeatureTaskAction, {}, ctx);
    assert.equal(ctx.metadata.get(TASK_TRACKER_ID), "OPS-5");
    assert.equal(requests.filter(({ url, method }) => url.endsWith("/issue") && method === "POST").length, 1);
    await invokeAction(actions.closeFeatureTaskAction, {}, ctx);
    assert.equal(ctx.metadata.get(TASK_TRACKER_CLOSED), true);
    assert.ok(requests.some(({ url, method }) => url.endsWith("/issue") && method === "POST"));
    assert.ok(requests.some(({ url, method }) => url.includes("/transitions") && method === "POST"));
  } finally {
    if (oldUrl === undefined) delete process.env.JIRA_URL; else process.env.JIRA_URL = oldUrl;
    if (oldEmail === undefined) delete process.env.JIRA_EMAIL; else process.env.JIRA_EMAIL = oldEmail;
    if (oldToken === undefined) delete process.env.JIRA_API_TOKEN; else process.env.JIRA_API_TOKEN = oldToken;
    await rm(path, { recursive: true, force: true });
  }
});
