import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflow, validateWorkflow } from "../src/workflow/runner.js";
import { createIssueToReviewedPrWorkflow } from "../examples/workflows/issue-to-reviewed-pr.js";
import { createTestAction, createTestCheck } from "./workflow-contract-helpers.js";

const priorRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const runsDirectory = await mkdtemp(join(tmpdir(), "metafac-template-runs-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = runsDirectory;
after(async () => {
  if (priorRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = priorRunsDirectory;
  await rm(runsDirectory, { recursive: true, force: true });
});

function fixture(reviewResult: true | string = true) {
  const calls: string[] = [];
  const action = (id: string) => createTestAction(id, () => { calls.push(id); });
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
