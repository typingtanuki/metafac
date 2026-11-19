import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpToolAdapter } from "../src/integrations/mcp-adapter.js";

test("MCP tools are limited to host wiring and validate before authorization", async () => {
  let calls = 0;
  let authorizationCalls = 0;
  let authorizedEffect = "";
  const denied = createMcpToolAdapter({
    availableTools: ["runCompiler"],
    async authorize(request) { authorizationCalls++; authorizedEffect = request.effect; return false; },
    async execute() { calls++; return {}; },
  });
  assert.deepEqual(denied.listTools().map(({ name }) => name), ["runCompiler"]);

  const unwired = await denied.callTool({ name: "runLinter", arguments: { projectPath: "repo" } });
  assert.equal(unwired.isError, true);
  assert.match(unwired.content[0]!.text, /not wired/u);
  assert.equal(authorizationCalls, 0);
  assert.equal(calls, 0);

  const invalid = await denied.callTool({ name: "runCompiler", arguments: { projectPath: "repo", unexpected: true } });
  assert.equal(invalid.isError, true);
  assert.equal(authorizationCalls, 0);
  const blocked = await denied.callTool({ name: "runCompiler", arguments: { projectPath: "repo" } });
  assert.equal(blocked.isError, true);
  assert.equal(authorizedEffect, "local-execution");
  assert.equal(authorizationCalls, 1);
  assert.equal(calls, 0);
});

test("every wired MCP tool validates and authorizes its own call", async () => {
  const authorized: string[] = [];
  const dispatched: string[] = [];
  const adapter = createMcpToolAdapter({
    availableTools: ["runCompiler", "runLinter"],
    async authorize({ name }) { authorized.push(name); return true; },
    async execute(name) {
      dispatched.push(name);
      return name === "runCompiler"
        ? { compiler: "tsc", passed: true, exitCode: 0, summary: "compiled" }
        : { tool: "biome", passed: true, exitCode: 0, summary: "linted" };
    },
  });
  assert.deepEqual(adapter.listTools().map(({ name }) => name), ["runCompiler", "runLinter"]);
  for (const name of ["runCompiler", "runLinter"] as const) {
    const result = await adapter.callTool({ name, arguments: { projectPath: "repo" } });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0]!.text, name === "runCompiler" ? /compiled/u : /linted/u);
  }
  assert.deepEqual(authorized, ["runCompiler", "runLinter"]);
  assert.deepEqual(dispatched, ["runCompiler", "runLinter"]);
});

test("MCP adapter rejects output that violates the declared result schema", async () => {
  const adapter = createMcpToolAdapter({
    availableTools: ["runCompiler"],
    async authorize() { return true; },
    async execute() { return { compiler: "tsc", passed: "yes" }; },
  });
  const result = await adapter.callTool({ name: "runCompiler", arguments: { projectPath: "repo" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /result does not match/u);
});

