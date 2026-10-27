import assert from "node:assert/strict";
import { test } from "node:test";
import { agentToolContracts, validateAgentToolValue } from "../src/integrations/tool-contracts.js";

test("agent tool input schemas validate bounded, operation-specific arguments", () => {
  assert.deepEqual(validateAgentToolValue("runCompiler", "input", {
    projectPath: "/workspace/project", compiler: "tsc", timeoutMs: 300_000,
  }), []);

  const invalidCompiler = validateAgentToolValue("runCompiler", "input", {
    projectPath: " ", compiler: "unknown", timeoutMs: 300_001, surprise: true,
  });
  assert.equal(invalidCompiler.length, 4);
  assert.ok(invalidCompiler.some((error) => error.includes("projectPath has an invalid format")));
  assert.ok(invalidCompiler.some((error) => error.includes("compiler must be one of")));
  assert.ok(invalidCompiler.some((error) => error.includes("timeoutMs must be at most")));
  assert.ok(invalidCompiler.some((error) => error.includes("surprise is not allowed")));

  assert.deepEqual(validateAgentToolValue("runTaskTrackerOperation", "input", {
    operation: "create", repositoryPath: "/workspace/project", title: "Fix defect", provider: "beads",
  }), []);
  assert.ok(validateAgentToolValue("runTaskTrackerOperation", "input", {
    operation: "read", repositoryPath: "/workspace/project",
  }).some((error) => error.includes("match exactly one allowed result shape")));
  assert.deepEqual(validateAgentToolValue("runPullRequestOperation", "input", {
    operation: "merge", repositoryPath: "/workspace/project", pullRequestId: "42", mergeMethod: "squash",
  }), []);
  assert.equal(agentToolContracts.runPullRequestOperation.operationEffects?.merge, "remote-write");
});

test("agent tool result schemas reject malformed operation results", () => {
  assert.deepEqual(validateAgentToolValue("runCompiler", "result", {
    compiler: "tsc", passed: false, exitCode: 2, summary: "tsc build failed",
  }), []);
  assert.ok(validateAgentToolValue("getDiskUsage", "result", {
    path: "/", totalBytes: -1, usedBytes: 120, availableBytes: -1, capacityPercent: 120,
  }).length >= 3);

  assert.deepEqual(validateAgentToolValue("runPullRequestOperation", "result", {
    state: "success", checkedSha: "abc", currentHeadSha: "abc", checks: [{ name: "CI", state: "success" }],
  }), []);
  assert.ok(validateAgentToolValue("runPullRequestOperation", "result", {
    id: "", title: "Fix defect", state: "open", url: "https://example.invalid/pr/42", checkedSha: "abc",
  }).some((error) => error.includes("match exactly one allowed result shape")));
});

test("project validation result schema checks the per-tool result shapes", () => {
  assert.deepEqual(validateAgentToolValue("runProjectValidations", "result", {
    sourceFingerprint: "head:tree",
    sourceStable: true,
    compile: { compiler: "tsc", passed: true, exitCode: 0, summary: "tsc build passed" },
    lint: [{ tool: "eslint", passed: false, exitCode: 1, summary: "eslint reported issues" }],
    security: { tool: "osv-scanner", policy: "blocking", passed: false, vulnerabilityCount: 1, affectedPackageCount: 1, summary: "found vulnerability" },
  }), []);
  assert.ok(validateAgentToolValue("runProjectValidations", "result", {
    sourceFingerprint: "head:tree",
    sourceStable: true,
    compile: { compiler: "tsc", passed: true, exitCode: 0 },
  }).some((error) => error.includes("$.compile.summary is required")));
});
