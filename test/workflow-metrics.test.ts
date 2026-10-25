import assert from "node:assert/strict";
import { test } from "node:test";
import { formatWorkflowMetrics } from "../src/workflow/metrics.js";
import type { PersistedWorkflowRun } from "../src/workflow/run-store.js";

function run(id: string, status: PersistedWorkflowRun["status"], steps: PersistedWorkflowRun["steps"] = []): PersistedWorkflowRun {
  return { id, workflowName: "Metrics test", startedAt: new Date(0).toISOString(), status, steps, metadata: {} };
}
function step(name: string, attempt: number, status: PersistedWorkflowRun["steps"][number]["status"], startedAt: string, finishedAt?: string) {
  return { name, attempt, status, startedAt, ...(finishedAt && { finishedAt }) };
}

test("empty workflow metrics report unavailable data instead of zero rates", () => {
  assert.equal(formatWorkflowMetrics([]), "Recent workflow runs\nNo workflow runs to report.");
});

test("metrics summarize outcomes, retries, failures, and durations deterministically", () => {
  const runs = [
    run("success", "succeeded", [step("Compile", 1, "succeeded", "1970-01-01T00:00:00.000Z", "1970-01-01T00:00:01.000Z")]),
    run("failure", "failed", [
      step("Develop", 1, "failed", "1970-01-01T00:00:01.000Z", "1970-01-01T00:00:01.100Z"),
      step("Develop", 2, "failed", "1970-01-01T00:00:01.200Z", "1970-01-01T00:00:01.500Z"),
      step("Test", 1, "running", "invalid timestamp"),
    ]),
    run("cancelled", "cancelled"),
    run("running", "running"),
  ];
  const report = formatWorkflowMetrics(runs);
  assert.match(report, /succeeded: 1 \(25\.0%\)/);
  assert.match(report, /failed: 1 \(25\.0%\)/);
  assert.match(report, /cancelled: 1 \(25\.0%\)/);
  assert.match(report, /running: 1 \(25\.0%\)/);
  assert.match(report, /Compile: runs 1, attempts 1, retries 0, failures 0, duration 1\.0s total, 1\.0s average/);
  assert.match(report, /Develop: runs 1, attempts 2, retries 1, failures 2, duration 0\.4s total, 0\.2s average/);
  assert.match(report, /Test: runs 1, attempts 1, retries 0, failures 0, duration unavailable \(0\/1 durations available\)/);
  assert.equal(formatWorkflowMetrics(runs), report);
  assert.equal(formatWorkflowMetrics([...runs].reverse()), report);
});

test("missing or partial timestamps remain unavailable rather than contributing zero", () => {
  const report = formatWorkflowMetrics([
    run("partial", "succeeded", [
      step("Build", 1, "succeeded", "1970-01-01T00:00:00.000Z", "1970-01-01T00:00:02.000Z"),
      step("Build", 2, "succeeded", "invalid timestamp", "1970-01-01T00:00:03.000Z"),
    ]),
  ]);
  assert.match(report, /duration unavailable \(1\/2 durations available\)/);
  assert.ok(!report.includes("duration 2.0s total"));
});
