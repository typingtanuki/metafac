import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECK_GATES, CHECK_PIPELINES, runCheckPipeline } from "../.metafac/scripts/check-pipeline.js";

test("fast and CI pipelines share the project development checks", () => {
  assert.deepEqual(CHECK_PIPELINES.fast, ["development"]);
  assert.equal(CHECK_PIPELINES.ci.includes("development"), true);
  assert.equal(CHECK_GATES.development.args.join(" "), "--dir .metafac check");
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
    "NOT RUN: Build",
    "NOT RUN: Package, API, and CLI consumer",
    "NOT RUN: Documentation links and executable examples",
  ]);
});

test("successful fast check reports completion", async () => {
  const output: string[] = [];
  const passed = await runCheckPipeline("fast", () => ({ exitCode: 0 }), (line) => output.push(line));
  assert.equal(passed, true);
  assert.deepEqual(output, ["PASS: Tests and lint", "Pipeline passed: fast"]);
});
