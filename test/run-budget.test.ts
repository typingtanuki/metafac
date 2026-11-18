import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateExecutionBudget } from "../src/workflow/run-budget.js";

const limits = { maxElapsedMs: 60_000, maxCostUsd: 1 };

test("run budget permits exact boundary usage and blocks continuation when exceeded", () => {
  assert.deepEqual(evaluateExecutionBudget(limits, { elapsedMs: 60_000, costUsd: 1 }), {
    status: "within-budget", mayContinue: true, missingUsage: [], exceeded: [],
  });
  const exceeded = evaluateExecutionBudget(limits, { elapsedMs: 60_001, costUsd: 1.01 });
  assert.equal(exceeded.status, "exceeded");
  assert.equal(exceeded.mayContinue, false);
  assert.deepEqual(exceeded.exceeded, ["elapsedMs", "costUsd"]);
});

test("missing usage is unknown and never reported as a successful budget check", () => {
  const missing = evaluateExecutionBudget(limits, { elapsedMs: 1 });
  assert.equal(missing.status, "unknown");
  assert.equal(missing.mayContinue, false);
  assert.deepEqual(missing.missingUsage, ["costUsd"]);
});

test("run budgets reject invalid limits and measurements", () => {
  assert.throws(() => evaluateExecutionBudget({ ...limits, maxCostUsd: Number.NaN }, { elapsedMs: 1, costUsd: 0 }), /finite non-negative/);
  assert.throws(() => evaluateExecutionBudget(limits, { elapsedMs: -1, costUsd: 0 }), /finite non-negative/);
});
