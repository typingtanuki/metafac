import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import { classifyRunFailure, HumanHandoffError } from "../src/workflow/failure-taxonomy.js";

test("typed operation failures map to distinct statuses and recovery guidance", () => {
  const cases = [
    [new AgentFailureError("test-failure", "assertion failed"), "code-failure", "actionable"],
    [new AgentFailureError("malformed-output", "invalid report"), "code-failure", "actionable"],
    [new AgentFailureError("tool-not-found", "gradle unavailable"), "environment-blocked", "blocked"],
    [new AgentFailureError("timeout", "operation timed out"), "environment-blocked", "blocked"],
    [new AgentFailureError("authorization-denied", "publish denied"), "policy-denied", "blocked"],
    [new HumanHandoffError("Approval required"), "human-handoff", "waiting-human"],
  ] as const;
  for (const [error, category, status] of cases) {
    const result = classifyRunFailure(error);
    assert.equal(result.category, category);
    assert.equal(result.status, status);
    assert.ok(result.recoveryGuidance.length > 0);
  }
});

test("unknown errors require inspection instead of automatic retry", () => {
  const failure = classifyRunFailure(new Error("provider result uncertain"));
  assert.equal(failure.category, "unknown");
  assert.equal(failure.status, "blocked");
  assert.match(failure.recoveryGuidance, /before retrying/);
});
