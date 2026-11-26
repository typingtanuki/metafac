import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_GATES, CHECK_PIPELINES, runCheckPipeline } from "../.metafac/scripts/check-pipeline.js";

test("fast and CI pipelines share development checks and expose offline Rust fixtures", () => {
  assert.deepEqual(CHECK_PIPELINES.fast, ["development", "fixtures"]);
  assert.deepEqual(CHECK_PIPELINES.ci.slice(1, 3), ["development", "fixtures"]);
  assert.equal(CHECK_GATES.development.args.join(" "), "--dir .metafac check");
  assert.equal(CHECK_GATES.fixtures.file, "cargo");
  assert.equal(CHECK_GATES.fixtures.args.join(" "), "test --locked --test agent_behavior");
  assert.match(CHECK_GATES.fixtures.name, /no model request/u);
});

test("failed CI gate reports passed, failed, and not-run stages", async () => {
  const executed: string[] = [];
  const output: string[] = [];
  const passed = await runCheckPipeline("ci", (gate) => {
    executed.push(gate.name);
    return { exitCode: gate.name === "Tests and lint" ? 1 : 0, output: "diagnostic output" };
  }, (line) => output.push(line));

  assert.equal(passed, false);
  assert.deepEqual(executed, [CHECK_GATES.typecheck.name, CHECK_GATES.development.name]);
  assert.deepEqual(output, [
    "PASS: TypeScript examples and source",
    "FAIL: Tests and lint (exit 1)",
    "diagnostic output",
    "NOT RUN: Rust-native offline agent fixture and grader checks (no model request)",
    "NOT RUN: Build",
    "NOT RUN: Package and API consumer",
    "NOT RUN: Documentation links and executable examples",
  ]);
});

test("successful fast check reports completion", async () => {
  const output: string[] = [];
  const passed = await runCheckPipeline("fast", () => ({ exitCode: 0 }), (line) => output.push(line));
  assert.equal(passed, true);
  assert.deepEqual(output, [
    "PASS: Tests and lint",
    "PASS: Rust-native offline agent fixture and grader checks (no model request)",
    "Pipeline passed: fast",
  ]);
});
