import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { reviewFeatureAction } from "../src/workflow/actions/review-feature.js";
import { REVIEWER_MODEL, REVIEW_OUTCOMES, WORKFLOW_DEFINITION_FINGERPRINT, piModelKey } from "../src/workflow/metadata.js";
import { workflowDefinitionFingerprint } from "../src/workflow/definition-fingerprint.js";
import { formatWorkflowRunDetail } from "../src/workflow/presentation.js";
import { lookupWorkflowRun, persistWorkflowRun } from "../src/workflow/run-store.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";
import { createTestAction, invokeAction } from "./workflow-contract-helpers.js";

const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const runsDirectory = await mkdtemp(join(tmpdir(), "factory-provenance-runs-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = runsDirectory;
after(async () => {
  if (previousRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
  await rm(runsDirectory, { recursive: true, force: true });
});

function context(id: string): WorkflowContext {
  return { id, workflowName: "Provenance test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map<string, unknown>([
    [piModelKey(REVIEWER_MODEL), { model: { id: "reviewer-model" }, modelRuntime: {} }],
    ["repositoryPath", "/tmp/private-repository"],
    ["featurePrompt", "private original prompt"],
  ]) };
}

const fingerprint = `${"a".repeat(40)}:${"b".repeat(40)}`;

test("review decisions persist as bounded sanitized outcomes tied to the reviewed source", async () => {
  const ctx = context("00000000-0000-4000-8000-000000000001");
  await invokeAction(reviewFeatureAction("quality", async () => "CHANGES_REQUIRED: Fix the issue. Bearer secret-value", async () => fingerprint), {
    prompt: "private original prompt", repositoryPath: "/tmp/private-repository",
  }, ctx);
  await invokeAction(reviewFeatureAction("request", async () => "OK", async () => fingerprint), {
    prompt: "private original prompt", repositoryPath: "/tmp/private-repository",
  }, ctx);
  await persistWorkflowRun(ctx);
  const stored = JSON.parse(await readFile(join(runsDirectory, `${ctx.id}.json`), "utf8"));
  assert.deepEqual(stored.metadata.reviewOutcomes, [
    { scope: "quality", attempt: 1, decision: "changes-required", sourceFingerprint: fingerprint, sourceStable: true, summary: "CHANGES_REQUIRED: Fix the issue. Bearer [REDACTED]" },
    { scope: "request", attempt: 1, decision: "approved", sourceFingerprint: fingerprint, sourceStable: true, summary: "Review approved." },
  ]);
  assert.ok(!JSON.stringify(stored).includes("secret-value"));
  assert.ok(!JSON.stringify(stored).includes("private original prompt"));
  assert.match(formatWorkflowRunDetail(stored), /quality review #1: changes-required/);
});

test("workflow shape fingerprint is stable, recorded, and legacy runs remain readable", async () => {
  const workflow: Workflow<object> = { name: "Versioned", description: "A graph", startStep: "Start", steps: [
    { name: "Start", description: "Does work", action: createTestAction("action") },
  ] };
  const stable = workflowDefinitionFingerprint(workflow);
  assert.equal(stable, workflowDefinitionFingerprint({ ...workflow, steps: [...workflow.steps] }));
  assert.notEqual(stable, workflowDefinitionFingerprint({ ...workflow, description: "Changed graph" }));
  assert.notEqual(stable, workflowDefinitionFingerprint({
    ...workflow,
    steps: [{
      ...workflow.steps[0]!,
      action: createTestAction("action-with-different-contract"),
    }],
  }));
  const result = await runWorkflow(workflow);
  assert.equal(result.metadata.get(WORKFLOW_DEFINITION_FINGERPRINT), stable);
  const stored = await lookupWorkflowRun(result.id);
  assert.equal(stored.status, "found");
  if (stored.status === "found") {
    assert.equal(stored.run.workflowDefinitionFingerprint, stable);
    assert.match(formatWorkflowRunDetail(stored.run), new RegExp(`Workflow definition: ${stable}`));
  }

  const legacyId = "00000000-0000-4000-8000-000000000002";
  await writeFile(join(runsDirectory, `${legacyId}.json`), JSON.stringify({ id: legacyId, workflowName: "Old", startedAt: "2026-01-01T00:00:00.000Z", status: "succeeded", steps: [], metadata: {} }));
  const legacy = await lookupWorkflowRun(legacyId);
  assert.equal(legacy.status, "found");
  if (legacy.status === "found") assert.equal(legacy.run.workflowDefinitionFingerprint, undefined);
});

test("malformed review outcomes are excluded from persisted run data", async () => {
  const ctx = context("00000000-0000-4000-8000-000000000003");
  ctx.metadata.set(REVIEW_OUTCOMES, [
    { scope: "quality", attempt: 1, decision: "approved", sourceFingerprint: fingerprint, sourceStable: true, summary: "ok" },
    { scope: "unknown", attempt: 2, decision: "approved", sourceFingerprint: fingerprint, sourceStable: true, summary: "unsafe" },
    { scope: "request", attempt: 1, decision: "approved", sourceFingerprint: "invalid", sourceStable: true, summary: "unsafe" },
  ]);
  await persistWorkflowRun(ctx);
  const stored = JSON.parse(await readFile(join(runsDirectory, `${ctx.id}.json`), "utf8"));
  assert.deepEqual(stored.metadata.reviewOutcomes, [
    { scope: "quality", attempt: 1, decision: "approved", sourceFingerprint: fingerprint, sourceStable: true, summary: "ok" },
  ]);
});
