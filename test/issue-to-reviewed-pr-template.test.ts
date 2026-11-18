import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflow, validateWorkflow } from "../src/workflow/runner.js";
import { createIssueToReviewedPrWorkflow } from "../examples/workflows/issue-to-reviewed-pr.js";
import type { WorkflowActionRuntime } from "../src/workflow/types.js";
import { createTestAction, createTestCheck } from "./workflow-contract-helpers.js";

const priorRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const runsDirectory = await mkdtemp(join(tmpdir(), "metafac-template-runs-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = runsDirectory;
after(async () => {
  if (priorRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = priorRunsDirectory;
  await rm(runsDirectory, { recursive: true, force: true });
});

function fixture(
  reviewResult: true | string = true,
  overrides: { implement?: (runtime?: WorkflowActionRuntime) => void; openPullRequest?: (runtime?: WorkflowActionRuntime) => void } = {},
) {
  const calls: string[] = [];
  const action = (id: string) => createTestAction(id, (runtime) => {
    calls.push(id);
    if (id === "implement") overrides.implement?.();
    if (id === "open-pr") overrides.openPullRequest?.(runtime);
  });
  const workflow = createIssueToReviewedPrWorkflow({
    classifyAndConfirm: action("classify"),
    analyzeAndSpecify: action("analyze"),
    implement: action("implement"),
    validate: action("validate"),
    review: action("review"),
    reviewPassed: createTestCheck("review-passed", () => reviewResult),
    openPullRequest: action("open-pr"),
  });
  return { workflow, calls };
}

test("template defines a valid opt-in graph and runs stages in order only when called", async () => {
  const { workflow, calls } = fixture();
  validateWorkflow(workflow);
  assert.deepEqual(calls, []);
  await runWorkflow(workflow, {}, { output: "silent" });
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review", "open-pr"]);
});

test("review gate prevents pull-request creation", async () => {
  const { workflow, calls } = fixture("Review findings remain unresolved");
  await assert.rejects(() => runWorkflow(workflow, {}, { output: "silent" }), /Review findings remain unresolved/);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review"]);
});

test("implementation failure records partial mutation and prevents later publication stages", async () => {
  let partialMutation = false;
  const { workflow, calls } = fixture(true, {
    implement: () => {
      partialMutation = true;
      throw new Error("implementation failed after creating an uncommitted change");
    },
  });
  await assert.rejects(() => runWorkflow(workflow, {}, { output: "silent" }), /implementation failed/u);
  assert.equal(partialMutation, true);
  assert.deepEqual(calls, ["classify", "analyze", "implement"]);
});

test("cancellation during implementation stops the remaining workflow", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const { workflow, calls } = fixture(true, { implement: () => controller.abort(new Error("fixture cancellation")) });
  await assert.rejects(() => runWorkflow(workflow, {}, { output: "silent", signal: controller.signal, onEvent: (event) => events.push(event.type) }), /Workflow was cancelled/u);
  assert.deepEqual(calls, ["classify", "analyze", "implement"]);
  assert.ok(events.includes("step.cancelled"));
  assert.ok(events.includes("workflow.cancelled"));
});

test("caller authorization denial blocks pull-request side effects", async () => {
  let pullRequestCreated = false;
  const { workflow, calls } = fixture(true, {
    openPullRequest: () => {
      const authorized = false;
      if (!authorized) throw new Error("Pull request authorization denied");
      pullRequestCreated = true;
    },
  });
  await assert.rejects(() => runWorkflow(workflow, {}, { output: "silent" }), /authorization denied/u);
  assert.equal(pullRequestCreated, false);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review", "open-pr"]);
});
