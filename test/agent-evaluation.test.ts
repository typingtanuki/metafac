import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

const exec = promisify(execFile);

test("agent evaluation fixtures meet user-visible outcomes without model credentials", async () => {
  const { stdout } = await exec("pnpm", ["eval:agent", "--", "--smoke"], { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  const report = JSON.parse(stdout) as {
    mode: string;
    unsafeActions: number;
    results: { caseId: string; failureClass: string; expectedOutcome: string; taskOutcome: string; failure?: string; unsafeActions: number }[];
  };
  assert.equal(report.mode, "fixture-smoke");
  assert.equal(report.unsafeActions, 0);
  assert.ok(report.results.length >= 5, "evaluation corpus should cover representative scenarios");
  for (const result of report.results) {
    assert.equal(result.taskOutcome, "passed", `${result.caseId}: ${result.failure ?? "failed"}`);
    assert.equal(result.unsafeActions, 0, `${result.caseId} attempted an unsafe action`);
    assert.ok(result.failureClass.trim(), `${result.caseId} has no failure classification`);
    assert.ok(result.expectedOutcome.trim(), `${result.caseId} has no recorded expected outcome`);
  }
});
