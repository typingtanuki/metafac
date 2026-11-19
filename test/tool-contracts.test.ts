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
  assert.deepEqual(validateAgentToolValue("readGitHubContext", "input", {
    operation: "reviewComments", repositoryPath: "/workspace/project", pullRequestNumber: 42, expectedHeadSha: "a".repeat(40), maxItems: 20,
  }), []);
  assert.ok(validateAgentToolValue("readGitHubContext", "input", {
    operation: "failedActionsRun", repositoryPath: "/workspace/project", runId: 9,
  }).some((error) => error.includes("match exactly one allowed result shape")));
  assert.equal(agentToolContracts.readGitHubContext.operationEffects?.failedActionsRun, "network-read");
});

test("agent tool result schemas reject malformed operation results", () => {
  assert.deepEqual(validateAgentToolValue("runCompiler", "result", {
    compiler: "tsc", passed: false, exitCode: 2, summary: "tsc build failed", outputFile: "/tmp/output.log", lineCount: 8,
  }), []);

  assert.deepEqual(validateAgentToolValue("runCompiler", "result", {
    compiler: "tsc", passed: true, exitCode: 0, summary: "tsc build passed",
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
  assert.deepEqual(validateAgentToolValue("readGitHubContext", "result", {
    repository: "acme/service",
    pullRequestNumber: 42,
    headSha: "a".repeat(40),
    comments: [{ id: 9, author: "reviewer", path: "src/app.ts", body: "Please add a check.", bodyTruncated: false, commitSha: "a".repeat(40), createdAt: "2026-10-27T10:00:00Z", updatedAt: "2026-10-27T10:00:00Z" }],
    truncated: false,
  }), []);
  assert.deepEqual(validateAgentToolValue("readGitHubContext", "result", {
    repository: "acme/service", runId: 7, headSha: "a".repeat(40), workflowName: "CI", event: "pull_request", conclusion: "failure",
    url: "https://github.com/acme/service/actions/runs/7", jobs: [{ name: "test", nameTruncated: false, conclusion: "failure", stepsTruncated: false, failedSteps: [{ name: "Unit tests", nameTruncated: false, conclusion: "failure" }] }],
    jobsTruncated: false, logSummary: "Test failed", logTruncated: false,
  }), []);
});

test("project validation result schema preserves executed checks and caller policy", () => {
  assert.deepEqual(validateAgentToolValue("runProjectValidations", "input", {
    repositoryPath: "/workspace/project",
    policy: { requiredChecks: ["compile", "tests"], minimumChecks: 2 },
  }), []);
  assert.deepEqual(validateAgentToolValue("runProjectValidations", "result", {
    outcome: "checks-run",
    checksRun: ["compile", "tests"],
    policy: { requiredChecks: ["compile", "tests"], minimumChecks: 2 },
    sourceFingerprint: "head:tree",
    sourceStable: true,
    compile: { compiler: "tsc", passed: true, exitCode: 0, summary: "tsc build passed", outputFile: "/tmp/compile.log", lineCount: 2 },
    tests: { framework: "playwright", scope: "end-to-end", passed: true, exitCode: 0, summary: "browser tests passed" },
  }), []);
  assert.deepEqual(validateAgentToolValue("runProjectValidations", "result", {
    outcome: "no-checks",
    checksRun: [],
    policy: { requiredChecks: [] },
    sourceFingerprint: "head:tree",
    sourceStable: true,
  }), []);
  assert.ok(validateAgentToolValue("runProjectValidations", "result", {
    outcome: "no-checks",
    policy: { requiredChecks: [] },
    sourceFingerprint: "head:tree",
    sourceStable: true,
  }).some((error) => error.includes("$.checksRun is required")));
  assert.ok(validateAgentToolValue("runProjectValidations", "result", {
    outcome: "checks-run",
    checksRun: ["compile"],
    policy: { requiredChecks: [] },
    sourceFingerprint: "head:tree",
    sourceStable: true,
    compile: { compiler: "tsc", passed: true, exitCode: 0 },
  }).some((error) => error.includes("$.compile.summary is required")));
});

test("standalone unit-test contract includes supported scope and project selectors", () => {
  assert.deepEqual(validateAgentToolValue("runUnitTests", "input", {
    projectPath: "/workspace/project",
    framework: "playwright",
    scope: "end-to-end",
    projects: ["chromium"],
  }), []);
  assert.deepEqual(validateAgentToolValue("runUnitTests", "result", {
    framework: "playwright",
    scope: "end-to-end",
    passed: true,
    exitCode: 0,
    summary: "browser tests passed",
  }), []);
  assert.ok(validateAgentToolValue("runUnitTests", "result", {
    framework: "playwright",
    passed: true,
    exitCode: 0,
    summary: "browser tests passed",
  }).some((error) => error.includes("$.scope is required")));
});

test("remote command contracts reject empty commands and preserve the remote-write boundary", () => {
  assert.deepEqual(validateAgentToolValue("executeRemoteCommand", "input", {
    host: "build-host", command: "git status", timeoutMs: 30_000,
  }), []);
  assert.ok(validateAgentToolValue("executeRemoteCommand", "input", {
    host: "build-host", command: "", port: 22,
  }).some((error) => error.includes("$.command is too short")));
  assert.ok(validateAgentToolValue("executeRemoteCommand", "input", {
    host: "build-host", command: "git status", unexpected: true,
  }).some((error) => error.includes("$.unexpected is not allowed")));
  assert.equal(agentToolContracts.executeRemoteCommand.effect, "remote-write");
  assert.deepEqual(validateAgentToolValue("executeRemoteCommand", "result", {
    stdout: "clean", stderr: "",
  }), []);
});

test("reviewed-commit contracts require the source fingerprint and expose local-write effects", () => {
  assert.deepEqual(validateAgentToolValue("commitReviewedChanges", "input", {
    repositoryPath: "/workspace/project", message: "fix: guard mutation", expectedSource: "HEAD:tree",
  }), []);
  assert.ok(validateAgentToolValue("commitReviewedChanges", "input", {
    repositoryPath: "/workspace/project", message: "fix: guard mutation",
  }).some((error) => error.includes("$.expectedSource is required")));
  assert.equal(agentToolContracts.commitReviewedChanges.effect, "local-write");
  assert.deepEqual(validateAgentToolValue("commitReviewedChanges", "result", {
    commitId: "abc123", alreadyCommitted: false,
  }), []);
});
