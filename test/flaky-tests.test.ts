import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeTestHistory } from "../src/workflow/flaky-tests.js";

const passed = { attempt: 2, outcome: "passed" as const, startedAt: "2026-11-20T01:00:00.000Z", durationMs: 120 };
const failed = { attempt: 1, outcome: "failed" as const, startedAt: "2026-11-20T00:59:00.000Z", durationMs: 90, failure: "assertion mismatch" };

test("pass after failure remains flaky with original failure evidence", () => {
  const result = summarizeTestHistory({ testId: "suite.test", environmentId: "linux-node22", attempts: [failed, passed] });
  assert.equal(result.status, "flaky");
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0]?.failure, "assertion mismatch");
});

test("all failed and empty attempt histories are not reported as passing", () => {
  assert.equal(summarizeTestHistory({ testId: "suite.test", environmentId: "linux", attempts: [failed] }).status, "failed");
  assert.equal(summarizeTestHistory({ testId: "suite.test", environmentId: "linux", attempts: [] }).status, "unknown");
});

test("invalid attempt order or missing failure details are rejected", () => {
  assert.throws(() => summarizeTestHistory({ testId: "suite.test", environmentId: "linux", attempts: [passed] }), /consecutively/);
  assert.throws(() => summarizeTestHistory({ testId: "suite.test", environmentId: "linux", attempts: [{ ...failed, attempt: 1, failure: " " }] }), /failure evidence/);
});
