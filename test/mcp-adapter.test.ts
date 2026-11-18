import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpToolAdapter } from "../src/integrations/mcp-adapter.js";

test("MCP tool calls validate schemas and require host authorization before dispatch", async () => {
  let calls = 0;
  let authorizedEffect = "";
  const denied = createMcpToolAdapter({
    async authorize(request) { authorizedEffect = request.effect; return false; },
    async execute() { calls++; return {}; },
  });
  const tool = denied.listTools().find(({ name }) => name === "runCompiler");
  assert.ok(tool);
  assert.equal(tool.name, "runCompiler");
  const invalid = await denied.callTool({ name: "runCompiler", arguments: { projectPath: "repo", unexpected: true } });
  assert.equal(invalid.isError, true);
  assert.equal(calls, 0);
  const blocked = await denied.callTool({ name: "runCompiler", arguments: { projectPath: "repo" } });
  assert.equal(blocked.isError, true);
  assert.equal(authorizedEffect, "local-execution");
  assert.equal(calls, 0);

  const allowed = createMcpToolAdapter({
    async authorize() { return true; },
    async execute() { calls++; return { compiler: "tsc", passed: true, exitCode: 0, summary: "compiled" }; },
  });
  const result = await allowed.callTool({ name: "runCompiler", arguments: { projectPath: "repo" } });
  assert.equal(result.isError, undefined);
  assert.equal(calls, 1);
  assert.match(result.content[0]!.text, /compiled/u);
});

test("MCP adapter rejects output that violates the declared result schema", async () => {
  const adapter = createMcpToolAdapter({
    async authorize() { return true; },
    async execute() { return { compiler: "tsc", passed: "yes" }; },
  });
  const result = await adapter.callTool({ name: "runCompiler", arguments: { projectPath: "repo" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /result does not match/u);
});
