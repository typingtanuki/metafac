import assert from "node:assert/strict";
import { test } from "node:test";
import { selectImpactedTests } from "../src/workflow/test-impact.js";

const rules = [
  { sourcePrefix: "src/workflow", tests: ["test/workflow.test.ts", "test/queue.test.ts"] },
  { sourcePrefix: "src/integrations", tests: ["test/integrations.test.ts"] },
];
const fallback = ["test/full-suite.test.ts"];

test("impact selection is deterministic, reasoned, and always keeps the full-suite gate", () => {
  const result = selectImpactedTests(["src/workflow/runner.ts", "src/workflow/queue.ts"], rules, fallback);
  assert.equal(result.mode, "selected");
  assert.deepEqual(result.selectedTests, ["test/queue.test.ts", "test/workflow.test.ts"]);
  assert.equal(result.rationale.length, 2);
  assert.equal(result.fullSuiteRequired, true);
});

test("unknown or empty change maps broaden to configured safe tests", () => {
  const unknown = selectImpactedTests(["tools/new-generator.ts"], rules, fallback);
  assert.equal(unknown.mode, "fallback");
  assert.deepEqual(unknown.selectedTests, fallback);
  assert.match(unknown.rationale[0]!, /unmapped/);
  assert.equal(selectImpactedTests([], rules, fallback).mode, "fallback");
});

test("invalid paths and empty fallback suites are rejected", () => {
  assert.throws(() => selectImpactedTests(["../secret"], rules, fallback), /repository-relative/);
  assert.throws(() => selectImpactedTests(["src/workflow/a.ts"], rules, []), /fallback test suite/);
});
