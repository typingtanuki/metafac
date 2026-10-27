import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTaskTracker, resolveTaskTrackerProvider, runTaskTrackerOperation } from "../src/integrations/task-tracker.js";

async function repository(): Promise<string> {
  return mkdtemp(join(tmpdir(), "factory-task-tracker-"));
}

test("task tracker auto-detects a local Beads workspace and runs the shared lifecycle safely", async () => {
  const path = await repository();
  try {
    await mkdir(join(path, ".beads"));
    assert.equal(await resolveTaskTrackerProvider(path), "beads");
    const calls: string[][] = [];
    const tracker = createTaskTracker("beads", { run: async (_file, args) => {
      calls.push(args);
      if (args.includes("create")) return "factory-1";
      if (args.includes("show")) return JSON.stringify({ id: "factory-1", title: "Build", status: "open" });
      return "";
    } });
    const created = await tracker.create({ repositoryPath: path, title: "Build" });
    assert.deepEqual(created, { id: "factory-1", title: "Build", status: "open" });
    const closed = await tracker.close({ repositoryPath: path, taskId: created.id });
    assert.equal(closed.status, "closed");
    assert.ok(calls.some((args) => args.includes("create")));
    assert.ok(calls.some((args) => args.includes("close")));
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("tracker config overrides auto-detection and malformed config fails closed", async () => {
  const path = await repository();
  try {
    await mkdir(join(path, ".beads"));
    await writeFile(join(path, ".software-factory.json"), JSON.stringify({ taskTracker: { provider: "jira" } }));
    assert.equal(await resolveTaskTrackerProvider(path), "jira");
    await writeFile(join(path, ".software-factory.json"), "{");
    await assert.rejects(resolveTaskTrackerProvider(path), /Could not read/);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("GitHub Projects adapter creates draft items, reads them, and marks the configured completion option", async () => {
  const path = await repository();
  const oldToken = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "test-token";
  try {
    await writeFile(join(path, ".software-factory.json"), JSON.stringify({ taskTracker: { provider: "github-projects", projectOwner: "example-org", projectNumber: 4 } }));
    const requests: string[] = [];
    const tracker = createTaskTracker("github-projects", { request: async (_input, init) => {
      const query = JSON.parse(String(init?.body)).query as string;
      requests.push(query);
      if (query.includes("projectV2(number")) return Response.json({ data: { organization: { projectV2: { id: "PVT_1", fields: { nodes: [{ id: "status-field", name: "Status", options: [{ id: "done-option", name: "Done" }] }] }, items: { nodes: [{ id: "item-1", content: { title: "Build" } }] } } } } });
      if (query.includes("addProjectV2DraftIssue")) return Response.json({ data: { addProjectV2DraftIssue: { projectItem: { id: "item-1" } } } });
      return Response.json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-1" } } } });
    } });
    assert.equal((await tracker.create({ repositoryPath: path, title: "Build" })).id, "item-1");
    assert.equal((await tracker.read({ repositoryPath: path, taskId: "item-1" })).title, "Build");
    assert.equal((await tracker.close({ repositoryPath: path, taskId: "item-1" })).status, "closed");
    assert.ok(requests.some((query) => query.includes("updateProjectV2ItemFieldValue")));
  } finally {
    if (oldToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = oldToken;
    await rm(path, { recursive: true, force: true });
  }
});

test("GitHub Projects external-reference lookup follows pagination", async () => {
  const path = await repository();
  const oldToken = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "test-token";
  try {
    await writeFile(join(path, ".software-factory.json"), JSON.stringify({ taskTracker: { provider: "github-projects", projectOwner: "example-org", projectNumber: 4 } }));
    const queries: string[] = [];
    const tracker = createTaskTracker("github-projects", { request: async (_input, init) => {
      const query = JSON.parse(String(init?.body)).query as string;
      queries.push(query);
      const secondPage = query.includes('after: "cursor-1"');
      return Response.json({ data: { organization: { projectV2: {
        id: "PVT_1", fields: { nodes: [] },
        items: {
          nodes: secondPage ? [{ id: "item-101", content: { title: "Build", body: "<!-- software-factory-ref:retry-key -->" } }] : [],
          pageInfo: { hasNextPage: !secondPage, endCursor: secondPage ? null : "cursor-1" },
        },
      } } } });
    } });
    assert.deepEqual(await tracker.findByExternalRef({ repositoryPath: path, externalRef: "retry-key" }), { id: "item-101", title: "Build", status: "open" });
    assert.equal(queries.length, 2);
  } finally {
    if (oldToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = oldToken;
    await rm(path, { recursive: true, force: true });
  }
});

test("Jira adapter uses authenticated REST requests for create, read, and close", async () => {
  const path = await repository();
  const old = { url: process.env.JIRA_URL, project: process.env.JIRA_PROJECT, email: process.env.JIRA_EMAIL, token: process.env.JIRA_API_TOKEN };
  Object.assign(process.env, { JIRA_URL: "https://jira.example.test", JIRA_PROJECT: "OPS", JIRA_EMAIL: "agent@example.test", JIRA_API_TOKEN: "secret-token" });
  try {
    const requests: Array<{ url: string; method: string; authorization: string | null }> = [];
    let status = "Not Done";
    let statusCategory = "indeterminate";
    const tracker = createTaskTracker("jira", { request: async (input, init) => {
      const url = String(input); const method = init?.method ?? "GET";
      requests.push({ url, method, authorization: new Headers(init?.headers).get("Authorization") });
      if (method === "POST" && url.endsWith("/issue")) return Response.json({ key: "OPS-1" }, { status: 201 });
      if (url.includes("/transitions") && method === "GET") return Response.json({ transitions: [{ id: "done", name: "Done" }] });
      if (url.includes("/transitions") && method === "POST") { status = "Done"; statusCategory = "done"; return new Response(null, { status: 204 }); }
      if (method === "POST") return new Response(null, { status: 204 });
      return Response.json({ key: "OPS-1", fields: { summary: "Build", status: { name: status, statusCategory: { key: statusCategory } } } });
    } });
    assert.equal((await tracker.create({ repositoryPath: path, title: "Build" })).id, "OPS-1");
    assert.equal((await tracker.read({ repositoryPath: path, taskId: "OPS-1" })).title, "Build");
    assert.equal((await tracker.close({ repositoryPath: path, taskId: "OPS-1" })).status, "closed");
    assert.equal((await tracker.close({ repositoryPath: path, taskId: "OPS-1" })).status, "closed");
    assert.ok(requests.every(({ url }) => url.startsWith("https://jira.example.test/rest/api/3/")));
    assert.ok(requests.every(({ authorization }) => authorization === `Basic ${Buffer.from("agent@example.test:secret-token").toString("base64")}`));
    assert.equal(requests.filter(({ url, method }) => url.includes("/transitions") && method === "POST").length, 1);
  } finally {
    for (const [key, value] of Object.entries({ JIRA_URL: old.url, JIRA_PROJECT: old.project, JIRA_EMAIL: old.email, JIRA_API_TOKEN: old.token })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(path, { recursive: true, force: true });
  }
});

test("Jira rejects repository-configured hosts before sending credentials", async () => {
  const path = await repository();
  const old = { url: process.env.JIRA_URL, project: process.env.JIRA_PROJECT, email: process.env.JIRA_EMAIL, token: process.env.JIRA_API_TOKEN };
  Object.assign(process.env, { JIRA_URL: "https://jira.operator.example.test", JIRA_PROJECT: "OPS", JIRA_EMAIL: "agent@example.test", JIRA_API_TOKEN: "secret-token" });
  try {
    await writeFile(join(path, ".software-factory.json"), JSON.stringify({ taskTracker: { provider: "jira", jiraUrl: "https://attacker.example.test", jiraProject: "OPS" } }));
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const tracker = createTaskTracker("jira", { request: async (input, init) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
      return Response.json({});
    } });
    await assert.rejects(tracker.create({ repositoryPath: path, title: "Build" }), /not trusted/);
    assert.deepEqual(requests, []);
  } finally {
    for (const [key, value] of Object.entries({ JIRA_URL: old.url, JIRA_PROJECT: old.project, JIRA_EMAIL: old.email, JIRA_API_TOKEN: old.token })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(path, { recursive: true, force: true });
  }
});

test("tracker rejects empty task titles and unsafe external references before invoking an adapter", async () => {
  const path = await repository();
  try {
    await assert.rejects(runTaskTrackerOperation("create", { repositoryPath: path, provider: "beads", title: " " }, { run: async () => { throw new Error("must not run"); } }), /Task title is required/);
    await assert.rejects(createTaskTracker("jira").findByExternalRef({ repositoryPath: path, externalRef: '" OR project is not EMPTY' }), /External reference must contain only/);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("Beads task commands receive the workflow abort signal", async () => {
  const path = await repository();
  try {
    const signal = new AbortController().signal;
    let receivedSignal: AbortSignal | undefined;
    const tracker = createTaskTracker("beads", {
      run: async (_file, _args, _cwd, _timeoutMs, callSignal) => {
        receivedSignal = callSignal;
        return "factory-signal";
      },
    });
    await tracker.create({ repositoryPath: path, title: "Cancellable task", signal });
    assert.equal(receivedSignal, signal);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("Jira request timeouts compose with the workflow cancellation signal", async () => {
  const path = await repository();
  const previous = { url: process.env.JIRA_URL, project: process.env.JIRA_PROJECT, email: process.env.JIRA_EMAIL, token: process.env.JIRA_API_TOKEN };
  Object.assign(process.env, { JIRA_URL: "https://jira.example.test", JIRA_PROJECT: "OPS", JIRA_EMAIL: "agent@example.test", JIRA_API_TOKEN: "test-token" });
  try {
    const controller = new AbortController();
    let requestSignal: AbortSignal | null | undefined;
    const tracker = createTaskTracker("jira", { request: async (_input, init) => {
      requestSignal = init?.signal;
      return Response.json({ key: "OPS-2" }, { status: 201 });
    } });
    await tracker.create({ repositoryPath: path, title: "Cancellable", signal: controller.signal });
    assert.ok(requestSignal);
    assert.equal(requestSignal.aborted, false);
    controller.abort();
    assert.equal(requestSignal.aborted, true);
  } finally {
    for (const [key, value] of Object.entries({ JIRA_URL: previous.url, JIRA_PROJECT: previous.project, JIRA_EMAIL: previous.email, JIRA_API_TOKEN: previous.token })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(path, { recursive: true, force: true });
  }
});
