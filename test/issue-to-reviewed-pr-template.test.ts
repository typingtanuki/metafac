import assert from "node:assert/strict";
import { after, test } from "node:test";
import { execFile } from "node:child_process";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkflow, validateWorkflow } from "../src/workflow/runner.js";
import { createIssueToReviewedPrWorkflow } from "../examples/workflows/issue-to-reviewed-pr.js";

import { createProjectValidationAction } from "../src/workflow/actions/project-validation.js";
import type { ProjectValidationCheck } from "../src/integrations/project-validation.js";
import { PROJECT_VALIDATION_RESULTS, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE } from "../src/workflow/metadata.js";
import type { WorkflowActionRuntime } from "../src/workflow/types.js";
import { createTestAction, createTestCheck } from "./workflow-contract-helpers.js";
import { promisify } from "node:util";

const priorRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const runsDirectory = await mkdtemp(join(tmpdir(), "metafac-template-runs-"));
const repositoryRoot = await mkdtemp(join(tmpdir(), "metafac-template-repository-"));
await writeFile(join(repositoryRoot, "tsconfig.json"), "{}\n");
const git = promisify(execFile);
await git("git", ["init", "-q"], { cwd: repositoryRoot });
await git("git", ["add", "."], { cwd: repositoryRoot });
await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: repositoryRoot });
process.env.SOFTWARE_FACTORY_RUNS_DIR = runsDirectory;
const compiler = { run: async () => ({ exitCode: 0 }) };
after(async () => {
  if (priorRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = priorRunsDirectory;
  await rm(runsDirectory, { recursive: true, force: true });
  await rm(repositoryRoot, { recursive: true, force: true });
});

function fixture(
  reviewResult: true | string = true,
  overrides: {
    implement?: (runtime?: WorkflowActionRuntime) => void;
    review?: (runtime?: WorkflowActionRuntime) => void | Promise<void>;
    openPullRequest?: (runtime?: WorkflowActionRuntime) => void;
    requiredChecks?: readonly ProjectValidationCheck[];
  } = {},
) {
  const calls: string[] = [];
  const action = (id: string) => createTestAction(id, (runtime) => {
    calls.push(id);
    if (id === "implement") overrides.implement?.(runtime);
    if (id === "open-pr") overrides.openPullRequest?.(runtime);
  });
  const validation = createProjectValidationAction({ compiler }, {
    requiredChecks: overrides.requiredChecks ?? ["compile"],
    minimumChecks: 1,
  });
  const review = createTestAction("review", async (runtime) => {
    calls.push("review");
    const evidence = runtime?.workflowContext.metadata.get(PROJECT_VALIDATION_RESULTS);
    if (!evidence || typeof evidence !== "object" || !("sourceFingerprint" in evidence) || typeof evidence.sourceFingerprint !== "string") {
      throw new Error("Validation evidence is missing its source fingerprint");
    }
    runtime?.workflowContext.metadata.set(QUALITY_REVIEW_SOURCE, evidence.sourceFingerprint);
    runtime?.workflowContext.metadata.set(REQUEST_REVIEW_SOURCE, evidence.sourceFingerprint);
    await overrides.review?.(runtime);
  });
  const workflow = createIssueToReviewedPrWorkflow({
    classifyAndConfirm: action("classify"),
    analyzeAndSpecify: action("analyze"),
    implement: action("implement"),
    validate: {
      ...validation,
      async run(input: Parameters<typeof validation.run>[0], context: Parameters<typeof validation.run>[1], runtime: Parameters<typeof validation.run>[2]) {
        calls.push("validate");
        return validation.run(input, context, runtime);
      },
    },
    review,
    reviewPassed: createTestCheck("review-passed", () => reviewResult),
    openPullRequest: action("open-pr"),
  });
  return { workflow, calls, input: { repositoryPath: repositoryRoot } };
}

test("template validates current source and required checks before opening a pull request", async () => {
  const { workflow, calls, input } = fixture();
  validateWorkflow(workflow);
  assert.deepEqual(calls, []);
  await runWorkflow(workflow, input, { output: "silent" });
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review", "open-pr"]);
});

test("review gate prevents pull-request creation", async () => {
  const { workflow, calls, input } = fixture("Review findings remain unresolved");
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent" }), /Review findings remain unresolved/);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review"]);
});

test("missing required project checks block pull-request creation", async () => {
  const { workflow, calls, input } = fixture(true, { requiredChecks: ["tests"] });
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent" }), /Required project checks did not run: tests/);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review"]);
});

test("source changes after validation and review make the evidence stale", async () => {
  const { workflow, calls, input } = fixture(true, {
    review: async () => writeFile(join(repositoryRoot, "changed.ts"), "export {};\n"),
  });
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent" }), /evidence is stale/u);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review"]);
});

test("implementation failure records partial mutation and prevents later publication stages", async () => {
  let partialMutation = false;
  const { workflow, calls, input } = fixture(true, {
    implement: () => {
      partialMutation = true;
      throw new Error("implementation failed after creating an uncommitted change");
    },
  });
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent" }), /implementation failed/u);
  assert.equal(partialMutation, true);
  assert.deepEqual(calls, ["classify", "analyze", "implement"]);
});

test("cancellation during implementation stops the remaining workflow", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const { workflow, calls, input } = fixture(true, { implement: () => controller.abort(new Error("fixture cancellation")) });
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent", signal: controller.signal, onEvent: (event) => events.push(event.type) }), /Workflow was cancelled/u);
  assert.deepEqual(calls, ["classify", "analyze", "implement"]);
  assert.ok(events.includes("step.cancelled"));
  assert.ok(events.includes("workflow.cancelled"));
});

test("caller authorization denial blocks the pull-request callback", async () => {
  let pullRequestCreated = false;
  const { workflow, calls, input } = fixture(true, {
    openPullRequest: () => {
      const authorized = false;
      if (!authorized) throw new Error("Pull request authorization denied");
      pullRequestCreated = true;
    },
  });
  await assert.rejects(() => runWorkflow(workflow, input, { output: "silent" }), /authorization denied/u);
  assert.equal(pullRequestCreated, false);
  assert.deepEqual(calls, ["classify", "analyze", "implement", "validate", "review", "open-pr"]);
});
