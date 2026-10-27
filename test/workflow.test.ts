import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createBeadAction } from "../src/workflow/actions/create-bead.js";
import { closeBeadAction } from "../src/workflow/actions/close-bead.js";
import { commitAction, conventionalCommitMessage } from "../src/workflow/actions/commit.js";
import { implementationPrompt } from "../src/workflow/actions/develop-feature.js";
import { subscribeToPiProgress } from "../src/workflow/actions/pi-progress.js";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { bundledDocumentationRules, documentationReviewPrompt, documentationRules } from "../src/workflow/actions/update-documentation.js";
import { updateDocumentationStep } from "../src/workflow/steps/code/update-documentation.js";
import { createFindingBeadsAction } from "../src/workflow/actions/create-finding-beads.js";
import { parseReviewFindings, reviewClosedBeadAction } from "../src/workflow/actions/review-closed-bead.js";
import { parseClosedBeads } from "../src/workflow/actions/select-closed-bead.js";
import { reviewFeatureAction } from "../src/workflow/actions/review-feature.js";
import { beadsEnabledCheck } from "../src/workflow/checks/beads-enabled.js";
import { cleanRepositoryCheck } from "../src/workflow/checks/clean-repository.js";
import { sourceSnapshotCurrentCheck } from "../src/workflow/checks/source-snapshot-current.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";
import { reviewRepositoryCheck } from "../src/workflow/checks/review-repository.js";
import { reviewApprovedCheck } from "../src/workflow/checks/review-approved.js";
import { reviewRetryLimitCheck } from "../src/workflow/checks/review-retry-limit.js";
import { BEAD_CLOSED, BEAD_ID, BEADS_ENABLED, COMMIT_ID, DEVELOPER_MODEL, FINDING_BEAD_IDS, getReviewFeedback, LAST_REVIEW_FEEDBACK, piModelKey, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, PROJECT_VALIDATION_EVIDENCE, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED, REVIEWER_MODEL, REVIEW_RETRIES, VALIDATED_SOURCE } from "../src/workflow/metadata.js";
import { getPiModel, selectModelAction, type PiSelection } from "../src/workflow/actions/select-model.js";
import { selectModelStep } from "../src/workflow/steps/triage/select-model.js";
import { readOnlyReviewSessionOptions } from "../src/workflow/actions/review-session-options.js";
import { pnpmWorkflow as featureWorkflow } from "../src/workflow/technology-workflows.js";
import { javaGradleWorkflow, jestWorkflow, kmpGradleWorkflow, kotlinGradleWorkflow, npmWorkflow, pnpmWorkflow } from "../src/workflow/technology-workflows.js";
import { createTechnologySteps } from "../src/integrations/technology-commands.js";
import { availableWorkflows } from "../src/workflow/catalog.js";
import { reviewWorkflow } from "../src/workflow/review-workflow.js";
import { formatWorkflowGraph, formatWorkflowRunDetail, workflowChoices } from "../src/workflow/presentation.js";
import { runWorkflow } from "../src/workflow/runner.js";
import { lookupWorkflowRun, persistWorkflowRun, recentWorkflowRuns } from "../src/workflow/run-store.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";

const execFileAsync = promisify(execFile);
const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const testRunsDirectory = await mkdtemp(join(tmpdir(), "factory-runs-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = testRunsDirectory;
after(async () => {
  if (previousRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
  await rm(testRunsDirectory, { recursive: true, force: true });
});

function testContext(metadata = new Map<string, unknown>()): WorkflowContext {
  return { id: "test-run", workflowName: "Test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata };
}

async function git(repositoryPath: string, ...args: string[]) {
  await execFileAsync("git", ["-C", repositoryPath, ...args]);
}

async function makeRepository(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "software-factory-"));
  await git(path, "init", "-q");
  await git(path, "config", "user.name", "Factory Test");
  await git(path, "config", "user.email", "factory@example.test");
  await writeFile(join(path, "README.md"), "baseline\n");
  await git(path, "add", "README.md");
  await git(path, "commit", "-qm", "chore: initialize test repository");
  return path;
}

async function verifiedSourceMetadata(repositoryPath: string): Promise<Map<string, unknown>> {
  const fingerprint = await workingTreeFingerprint(repositoryPath);
  return new Map([
    [QUALITY_REVIEW_SOURCE, fingerprint],
    [REQUEST_REVIEW_SOURCE, fingerprint],
    [VALIDATED_SOURCE, fingerprint],
  ]);
}

const reviewMetadata = () => new Map<string, unknown>([
  [REVIEW_APPROVED, false],
  [QUALITY_REVIEW_FEEDBACK, []],
  [REQUEST_REVIEW_FEEDBACK, []],
  [LAST_REVIEW_FEEDBACK, ""],
  [REVIEW_RETRIES, 0],
  [piModelKey(DEVELOPER_MODEL), { model: { id: "developer-model" }, modelRuntime: {} }],
  [piModelKey(REVIEWER_MODEL), { model: { id: "reviewer-model" }, modelRuntime: {} }],
]);

test("Pi progress displays thinking, tool activity, and response without tool arguments", () => {
  let listener: ((event: AgentSessionEvent) => void) | undefined;
  const output: string[] = [];
  let response = "";
  subscribeToPiProgress({ subscribe(callback) { listener = callback; return () => {}; } }, (delta) => { response += delta; }, (text) => output.push(text));
  const emit = (event: Partial<AgentSessionEvent>) => listener!(event as AgentSessionEvent);
  emit({ type: "message_update", message: {} as never, assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: {} as never } });
  emit({ type: "message_update", message: {} as never, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Planning\n\n", partial: {} as never } });
  emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "/private/secret" } });
  emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { secret: true }, isError: false });
  emit({ type: "tool_execution_start", toolCallId: "call-2", toolName: "bash", args: { command: "pnpm test --token=supersecret" } });
  emit({ type: "message_update", message: {} as never, assistantMessageEvent: { type: "text_start", contentIndex: 0, partial: {} as never } });
  emit({ type: "message_update", message: {} as never, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Done", partial: {} as never } });
  assert.match(output.join(""), /Thinking[\s\S]*Planning[\s\S]*Tool call: read[\s\S]*Tool completed: read[\s\S]*Tool call: bash[\s\S]*\$ pnpm test --token=\[REDACTED\][\s\S]*Response[\s\S]*Done/);
  assert.doesNotMatch(output.join(""), /private|supersecret/);
  assert.doesNotMatch(output.join(""), /\n[ \t]*\n/);
  assert.equal(response, "Done");
});

test("documentation rules prefer docs/rules.md and fall back to bundled Diataxis guidance", async () => {
  const repositoryPath = await mkdtemp(join(tmpdir(), "documentation-rules-"));
  try {
    assert.equal(await documentationRules(repositoryPath), bundledDocumentationRules);
    await mkdir(join(repositoryPath, "docs"));
    await writeFile(join(repositoryPath, "docs/rules.md"), "Project-specific rules");
    assert.equal(await documentationRules(repositoryPath), "Project-specific rules");
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("feature workflow reviews documentation after implementation and before code review", () => {
  const stepIndex = featureWorkflow.steps.findIndex((step) => step.name === updateDocumentationStep.name);
  assert.ok(stepIndex > 0);
  assert.equal(featureWorkflow.steps[stepIndex - 1]?.name, "Develop feature");
  assert.equal(featureWorkflow.steps[stepIndex]?.next, "Review code quality");
});

test("documentation review covers the project, not only working-tree changes", () => {
  const prompt = documentationReviewPrompt("Project rules");
  assert.match(prompt, /Review the project as a whole/);
  assert.match(prompt, /documentation and the relevant source, configuration, and tests/);
  assert.match(prompt, /not just current working-tree changes/);
  assert.match(prompt, /Do not modify code/);
  assert.match(prompt, /Project rules/);
});

test("all feature workflows run the optional Lighthouse step after technology checks and before commit", () => {
  for (const workflow of [javaGradleWorkflow, pnpmWorkflow, npmWorkflow, jestWorkflow, kotlinGradleWorkflow, kmpGradleWorkflow]) {
    const auditIndex = workflow.steps.findIndex((step) => step.name === "Lighthouse audit");
    assert.ok(auditIndex > 0, `${workflow.name} includes Lighthouse`);
    assert.equal(workflow.steps[auditIndex - 1]?.next, "Lighthouse audit");
    assert.equal(workflow.steps[auditIndex]?.next, "Commit feature");
  }
});

test("implementation prompt identifies a stale verified source snapshot", () => {
  assert.match(implementationPrompt("Add feature", [], "", "The working tree changed."), /Source snapshot feedback:\nThe working tree changed\./);
});

test("quality and request reviews are separate graph steps and either can route back to development", async () => {
  const prompts: string[] = [];
  let qualityReviews = 0;
  let requestReviews = 0;
  let commits = 0;
  const workflow: Workflow<{ prompt: string; repositoryPath: string }> = {
    name: "Scoped review cycle",
    description: "Quality and request compliance have separate review steps.",
    startStep: "Develop",
    initialMetadata: reviewMetadata(),
    steps: [
      {
        name: "Develop",
        description: "Implements the request and all feedback from either reviewer.",
        action: { name: "Develop action", description: "Records prompts for each graph visit.", execute: ({ prompt, context }) => { prompts.push(implementationPrompt(prompt!, getReviewFeedback(context.metadata))); } },
        next: "Quality review",
      },
      {
        name: "Quality review",
        description: "Checks code quality and standards only.",
        action: reviewFeatureAction("quality", async (_prompt, _path, model, priorFeedback) => {
          assert.equal(model.model.id, "reviewer-model");
          qualityReviews++;
          assert.ok(!priorFeedback.some((item) => item.startsWith("Request finding")));
          return qualityReviews === 1 ? "CHANGES_REQUIRED: Quality finding" : "OK";
        }, async () => "source-snapshot"),
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Request review", onFailure: "Develop" },
      },
      {
        name: "Request review",
        description: "Checks request compliance only.",
        action: reviewFeatureAction("request", async (_prompt, _path, model, priorFeedback) => {
          assert.equal(model.model.id, "reviewer-model");
          requestReviews++;
          assert.ok(!priorFeedback.some((item) => item.startsWith("Quality finding")));
          return requestReviews === 1 ? "CHANGES_REQUIRED: Request finding" : "OK";
        }, async () => "source-snapshot"),
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Commit", onFailure: "Develop" },
      },
      { name: "Commit", description: "Runs after both reviews approve.", action: { name: "Commit action", description: "Records commit.", execute: () => { commits++; } } },
    ],
  };

  await runWorkflow(workflow, { prompt: "Add feature", repositoryPath: "/tmp" });
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0], "Add feature");
  assert.ok(prompts[1].includes("Quality finding"));
  assert.ok(prompts[2].includes("Quality finding") && prompts[2].includes("Request finding"));
  assert.equal(qualityReviews, 3);
  assert.equal(requestReviews, 2);
  assert.equal(commits, 1);
});

test("review records its source and cannot approve a tree that changed during review", async () => {
  let calls = 0;
  const context = testContext(reviewMetadata());
  await reviewFeatureAction("quality", async () => "OK", async () => (++calls === 1 ? "before-review" : "after-review")).execute({
    prompt: "Add feature", repositoryPath: "/tmp", context,
  });
  assert.equal(context.metadata.get(QUALITY_REVIEW_SOURCE), "before-review");
  assert.equal(context.metadata.get(REVIEW_APPROVED), false);
  assert.match(String(context.metadata.get(QUALITY_REVIEW_FEEDBACK)), /changed during review/);
});

test("five failed reviews across both steps stop before a sixth failure", async () => {
  let developments = 0;
  let qualityReviews = 0;
  let requestReviews = 0;
  const feedbackSeen: string[][] = [];
  const workflow: Workflow<{ prompt: string; repositoryPath: string }> = {
    name: "Bounded scoped reviews",
    description: "One shared retry limit spans both review steps.",
    startStep: "Develop",
    initialMetadata: reviewMetadata(),
    steps: [
      { name: "Develop", description: "Implementation attempt.", action: { name: "Develop", description: "Counts attempts.", execute: () => { developments++; } }, next: "Quality review" },
      {
        name: "Quality review",
        description: "Alternates failures and passes.",
        action: reviewFeatureAction("quality", async (_prompt, _path, _model, priorFeedback) => {
          qualityReviews++;
          feedbackSeen.push(["quality", ...priorFeedback]);
          assert.ok(!priorFeedback.some((item) => item.startsWith("Request finding")));
          return qualityReviews % 2 === 1 ? `CHANGES_REQUIRED: Quality finding ${qualityReviews}` : "OK";
        }, async () => "source-snapshot"),
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Request review", onFailure: "Develop" },
      },
      {
        name: "Request review",
        description: "Always requests changes.",
        action: reviewFeatureAction("request", async (_prompt, _path, _model, priorFeedback) => {
          requestReviews++;
          feedbackSeen.push(["request", ...priorFeedback]);
          assert.ok(!priorFeedback.some((item) => item.startsWith("Quality finding")));
          return `CHANGES_REQUIRED: Request finding ${requestReviews}`;
        }, async () => "source-snapshot"),
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Commit", onFailure: "Develop" },
      },
      { name: "Commit", description: "Must not run.", action: { name: "Commit", description: "Must not commit.", execute: () => assert.fail("must not commit") } },
    ],
  };
  await assert.rejects(runWorkflow(workflow, { prompt: "Add feature", repositoryPath: "/tmp" }), /Review failed 5 times.*CHANGES_REQUIRED: Quality finding 5/);
  assert.equal(developments, 5);
  assert.equal(qualityReviews, 5);
  assert.equal(requestReviews, 2);
  assert.equal(feedbackSeen.length, 7);
  assert.ok(feedbackSeen.at(-1)![1].includes("Quality finding"));
});

test("switch failure skips action and follows the next graph edge", async () => {
  const executed: string[] = [];
  const workflow: Workflow<object> = {
    name: "Switch route",
    description: "A skipped step still advances to its graph successor.",
    startStep: "Optional step",
    steps: [
      {
        name: "Optional step",
        description: "Runs only when enabled.",
        preExecutionSwitch: { name: "Disabled", description: "Skip this step.", check: () => "Feature disabled." },
        action: { name: "Must skip", description: "Should not execute.", execute: () => { executed.push("skip"); } },
        next: "Next step",
      },
      { name: "Next step", description: "Continues after the optional step is skipped.", action: { name: "Continue", description: "Records execution.", execute: () => { executed.push("next"); } } },
    ],
  };
  await runWorkflow(workflow, {});
  assert.deepEqual(executed, ["next"]);
});

test("pre-gate and post-gate failures stop execution with their explanation", async () => {
  const events: string[] = [];
  const preGate: Workflow<object> = {
    name: "Pre-gate test",
    description: "A failed pre-gate blocks the action.",
    startStep: "Gated",
    steps: [{
      name: "Gated",
      description: "Requires precondition.",
      preExecutionGate: { name: "Precondition", description: "Must pass.", check: () => "precondition missing" },
      action: { name: "Action", description: "Would execute.", execute: () => { events.push("action"); } },
    }],
  };
  await assert.rejects(runWorkflow(preGate, {}), /Precondition.*precondition missing/);
  assert.equal(events.length, 0);

  const postGate: Workflow<{ complete?: boolean }> = {
    name: "Post-gate test",
    description: "A failed post-gate reports after action and sees updated options.",
    startStep: "Checked",
    steps: [{
      name: "Checked",
      description: "Validates its result.",
      action: { name: "Action", description: "Runs first.", execute: (options) => { options.complete = true; events.push("action"); } },
      postExecutionGate: { name: "Postcondition", description: "Must pass after action.", check: ({ complete }) => { events.push(complete ? "check-complete" : "check-incomplete"); return "postcondition missing"; } },
    }],
  };
  await assert.rejects(runWorkflow(postGate, {}), /Postcondition.*postcondition missing/);
  assert.deepEqual(events, ["action", "check-complete"]);
});

test("action-collected workflow options are visible to later checks and actions", async () => {
  const seen: string[] = [];
  const workflow: Workflow<{ prompt: string }> = {
    name: "Input flow",
    description: "Collects an option before using it.",
    startStep: "Input",
    steps: [
      { name: "Input", description: "Collects prompt.", action: { name: "Prompt", description: "Writes option.", execute: (options) => { options.prompt = "A feature"; } }, next: "Use input" },
      {
        name: "Use input",
        description: "Reads collected prompt.",
        preExecutionGate: { name: "Prompt present", description: "Requires prompt.", check: ({ prompt }) => { if (!prompt) return "missing prompt"; seen.push(prompt); return true; } },
        action: { name: "Record", description: "Captures prompt.", execute: ({ prompt }) => { if (prompt) seen.push(prompt); } },
      },
    ],
  };
  await runWorkflow(workflow, {});
  assert.deepEqual(seen, ["A feature", "A feature"]);
});

test("feature workflow routes rejected reviews back to development before commit", async () => {
  const workflow = {
    ...featureWorkflow,
    startStep: "Develop feature",
    initialMetadata: reviewMetadata(),
    steps: featureWorkflow.steps.filter(({ name }) => ["Develop feature", "Update documentation", "Review code quality", "Review request compliance", "pnpm build", "pnpm tests", "Lighthouse audit", "Commit feature", "Close feature task"].includes(name)).map((step) => {
      if (step.name === "Develop feature") return { ...step, action: { name: "Develop", description: "Stub development.", async execute(options: any) { options.context.metadata.set(QUALITY_REVIEW_SOURCE, "source"); } } };
      if (step.name === "Update documentation") return { ...step, action: { name: "Update docs", description: "Stub documentation update.", execute() {} } };
      if (step.name === "Review code quality") return { ...step, preExecutionGate: undefined, action: { name: "Reject review", description: "Rejects the feature.", async execute(options: any) { options.context.metadata.set(REVIEW_APPROVED, false); options.context.metadata.set(QUALITY_REVIEW_FEEDBACK, ["fix required"]); } } };
      if (step.name === "Review request compliance") return { ...step, preExecutionGate: undefined, action: { name: "Unexpected request review", description: "Must not run.", execute() { assert.fail("request review should not run after quality rejection"); } } };
      if (step.name === "pnpm build" || step.name === "pnpm tests" || step.name === "Lighthouse audit") return { ...step, action: { name: "Unexpected validation", description: "Must not run.", execute() { assert.fail("validation should not run after quality rejection"); } } };
      if (step.name === "Close feature task") return { ...step, action: { name: "Unexpected close", description: "Must not run.", execute() { assert.fail("task close should not run after quality rejection"); } } };
      return { ...step, action: { name: "Unexpected commit", description: "Must not run.", execute() { assert.fail("commit should not run after quality rejection"); } } };
    }),
  } as unknown as Workflow<{ prompt: string; repositoryPath: string }>;
  await assert.rejects(runWorkflow(workflow, { prompt: "Add feature", repositoryPath: "/tmp" }), /exceeded 100 step executions/);
});

test("technology workflows expose explicit pipelines without project tool detection", async () => {
  const repositoryPath = await makeRepository();
  await writeFile(join(repositoryPath, "gradlew"), "");
  await writeFile(join(repositoryPath, "gradlew.bat"), "");
  try {
    const gradleWrapper = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
    const expected = new Map([
      ["java-gradle", [[gradleWrapper, ["build"]], [gradleWrapper, ["test"]]]],
      ["pnpm", [[process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["run", "build"]], [process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["run", "test"]]]],
      ["npm", [[process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"]], [process.platform === "win32" ? "npm.cmd" : "npm", ["run", "test"]]]],
      ["jest", [[process.platform === "win32" ? "npm.cmd" : "npm", ["exec", "--offline", "--", "jest", "--runInBand"]]]],
      ["kotlin-gradle", [[gradleWrapper, ["build"]], [gradleWrapper, ["test"]]]],
      ["kmp-gradle", [[gradleWrapper, ["build"]], [gradleWrapper, ["allTests"]]]],
    ] as const);
    for (const [technology, commands] of expected) {
      const called: [string, string[]][] = [];
      const context = testContext();
      for (const step of createTechnologySteps(technology, { run: async (file, args) => { called.push([file, args]); return { exitCode: 0 }; } })) {
        await step.action!.execute({ context, repositoryPath });
      }
      assert.deepEqual(called, commands, technology);
      assert.equal(typeof context.metadata.get(VALIDATED_SOURCE), "string", technology);
    }
  } finally { await rm(repositoryPath, { recursive: true, force: true }); }
  const workflows = [javaGradleWorkflow, pnpmWorkflow, npmWorkflow, jestWorkflow, kotlinGradleWorkflow, kmpGradleWorkflow];
  assert.deepEqual(workflows.map(({ name }) => name), [
    "Java Gradle workflow", "pnpm workflow", "npm workflow", "Jest workflow", "Kotlin Gradle workflow", "KMP Gradle workflow",
  ]);
  for (const workflow of workflows) {
    const names = new Set(workflow.steps.map(({ name }) => name));
    for (const step of workflow.steps) {
      const targets = typeof step.next === "string" ? [step.next] : step.next ? [step.next.onPass, step.next.onFailure] : [];
      for (const target of targets) assert.ok(names.has(target), `${workflow.name}: ${step.name} targets missing step ${target}`);
    }
  }
  const failedContext = testContext();
  await assert.rejects(async () => createTechnologySteps("npm", { run: async () => ({ exitCode: 1, stderr: "build broke" }) })[0]!.action!.execute({ context: failedContext, repositoryPath }), /npm build failed/);
  assert.equal(failedContext.metadata.has(VALIDATED_SOURCE), false);
});

test("feature workflow keeps developer and reviewer as distinct graph steps", () => {
  assert.ok(featureWorkflow.name && featureWorkflow.description);
  assert.deepEqual(featureWorkflow.initialMetadata?.get(QUALITY_REVIEW_FEEDBACK), []);
  assert.deepEqual(featureWorkflow.initialMetadata?.get(REQUEST_REVIEW_FEEDBACK), []);
  assert.deepEqual(featureWorkflow.steps.map(({ name }) => name), [
    "Enter feature request", "Enter repository path", "Detect Beads", "Detect task tracker", "Check clean repository",
    "Select developer model", "Select reviewer model", "Create feature task", "Develop feature", "Update documentation", "Review code quality", "Review request compliance", "pnpm build", "pnpm tests", "Lighthouse audit", "Commit feature", "Close feature task",
  ]);
  assert.ok(featureWorkflow.steps.every((step) => step.name && step.description));
  const stepNames = new Set(featureWorkflow.steps.map(({ name }) => name));
  for (const step of featureWorkflow.steps) {
    const targets = typeof step.next === "string" ? [step.next] : step.next ? [step.next.onPass, step.next.onFailure] : [];
    for (const target of targets) assert.ok(stepNames.has(target), `${step.name} targets missing step ${target}`);
  }
  const develop = featureWorkflow.steps.find((step) => step.name === "Develop feature")!;
  assert.ok(develop.action);
  const quality = featureWorkflow.steps.find((step) => step.name === "Review code quality")!;
  const request = featureWorkflow.steps.find((step) => step.name === "Review request compliance")!;
  const commit = featureWorkflow.steps.find((step) => step.name === "Commit feature")!;
  assert.ok(commit.preExecutionSwitch);
  assert.deepEqual(commit.next && typeof commit.next !== "string" ? [commit.next.onPass, commit.next.onFailure] : [], ["Close feature task", "Develop feature"]);
  assert.equal(develop.next, "Update documentation");
  assert.ok(quality.action && quality.postExecutionGate);
  assert.deepEqual(quality.next && typeof quality.next !== "string" ? [quality.next.onPass, quality.next.onFailure] : [], ["Review request compliance", "Develop feature"]);
  assert.ok(request.action && request.postExecutionGate);
  assert.deepEqual(request.next && typeof request.next !== "string" ? [request.next.onPass, request.next.onFailure] : [], ["pnpm build", "Develop feature"]);
});

test("model selection steps store independent models by role identifier", async () => {
  const context = testContext();
  const developerModel = { model: { id: "developer-model" }, modelRuntime: {} } as unknown as PiSelection;
  const reviewerModel = { model: { id: "reviewer-model" }, modelRuntime: {} } as unknown as PiSelection;
  await selectModelAction(DEVELOPER_MODEL, async () => developerModel).execute({ context });
  await selectModelAction(REVIEWER_MODEL, async () => reviewerModel).execute({ context });
  assert.equal(getPiModel(context.metadata, DEVELOPER_MODEL), developerModel);
  assert.equal(getPiModel(context.metadata, REVIEWER_MODEL), reviewerModel);
  assert.notEqual(getPiModel(context.metadata, DEVELOPER_MODEL), getPiModel(context.metadata, REVIEWER_MODEL));
  const step = selectModelStep<object>(REVIEWER_MODEL, "Review");
  assert.equal(step.name, "Select reviewer model");
  assert.equal(step.next, "Review");
});

test("review sessions allow only read tools and exclude MCP tools", () => {
  assert.deepEqual(readOnlyReviewSessionOptions, {
    noTools: "all",
    tools: ["read", "grep", "find", "ls"],
    excludeTools: ["mcp__*"],
  });
  assert.ok(!readOnlyReviewSessionOptions.tools.some((tool) => ["bash", "edit", "write"].includes(tool)));
});

test("workflow chooser and preview display descriptions and graph routes", () => {
  const [choice] = workflowChoices([featureWorkflow]);
  assert.match(choice.name, /\u001b\[1mpnpm workflow\u001b\[22m/);
  assert.equal(choice.description, featureWorkflow.description);
  const graph = formatWorkflowGraph(featureWorkflow);
  assert.ok(graph.includes("Enter feature request"));
  assert.ok(graph.includes("Collects the requested feature"));
  assert.ok(graph.includes("Next: Enter repository path"));
  assert.ok(graph.includes("If Reviewer approved implementation passes: Review request compliance; otherwise: Develop feature"));
});

test("workflow validates graph targets and bounds accidental graph cycles", async () => {
  const missing: Workflow<object> = {
    name: "Missing target",
    description: "A route must name a step.",
    startStep: "Step",
    steps: [{ name: "Step", description: "Invalid edge.", action: { name: "Action", description: "No-op.", execute: () => {} }, next: "Unknown" }],
  };
  await assert.rejects(runWorkflow(missing, {}), /routes to unknown step/);
  let visits = 0;
  const cyclic: Workflow<object> = {
    name: "Cycle",
    description: "Graphs may cycle but execution is bounded.",
    startStep: "Repeat",
    maxStepExecutions: 2,
    steps: [{ name: "Repeat", description: "Loops forever.", action: { name: "Count", description: "Counts visits.", execute: () => { visits++; } }, next: "Repeat" }],
  };
  await assert.rejects(runWorkflow(cyclic, {}), /exceeded 2 step executions/);
  assert.equal(visits, 2);
  const invalid = {
    name: "Invalid",
    description: "A step must have a stage.",
    startStep: "Empty",
    steps: [{ name: "Empty", description: "No stages configured." }],
  } as unknown as Workflow<object>;
  await assert.rejects(runWorkflow(invalid, {}), /must define at least one/);
});

test("action failure stops workflow and prompt cancellation propagates", async () => {
  const executed: string[] = [];
  const workflow: Workflow<object> = {
    name: "Action failure",
    description: "An action error fails the workflow.",
    startStep: "Fails",
    steps: [
      { name: "Fails", description: "Throws.", action: { name: "Throw", description: "Failure.", execute: () => { throw new Error("action error"); } }, next: "Dependent" },
      { name: "Dependent", description: "Must not execute.", action: { name: "Record", description: "Would run.", execute: () => { executed.push("dependent"); } } },
    ],
  };
  await assert.rejects(runWorkflow(workflow, {}), /action error/);
  assert.deepEqual(executed, []);

  const cancellation = Object.assign(new Error("Cancelled"), { name: "ExitPromptError" });
  const cancelWorkflow: Workflow<object> = {
    name: "Prompt cancellation",
    description: "Propagates Inquirer cancellation.",
    startStep: "Prompt",
    steps: [{ name: "Prompt", description: "Can be cancelled.", action: { name: "Input", description: "Prompts.", execute: () => { throw cancellation; } } }],
  };
  await assert.rejects(runWorkflow(cancelWorkflow, {}), (error) => error === cancellation);
});

test("run context persists step history and only safe metadata references", async () => {
  const workflow: Workflow<{ prompt: string }> = {
    name: "Persistent context",
    description: "Records only safe workflow state.",
    startStep: "Record references",
    initialMetadata: new Map([[piModelKey(DEVELOPER_MODEL), { model: { provider: "test", id: "developer-model" }, modelRuntime: { apiKey: "do-not-persist-model-secret" } }], [piModelKey(REVIEWER_MODEL), { model: { provider: "test", id: "reviewer-model" }, modelRuntime: { apiKey: "do-not-persist-review-secret" } }]]),
    steps: [
      {
        name: "Record references",
        description: "Stores bead and commit references.",
        action: { name: "Record", description: "Adds safe and private metadata.", execute: ({ context }) => {
          context.metadata.set(BEAD_ID, "factory-safe");
          context.metadata.set(COMMIT_ID, "abc123");
          context.metadata.set(QUALITY_REVIEW_SOURCE, "source-tree-hash");
          context.metadata.set(FINDING_BEAD_IDS, ["factory-finding-1"]);
          context.metadata.set("privateValue", "do-not-persist");
        } },
        next: "Skipped step",
      },
      {
        name: "Skipped step",
        description: "Does not run its action.",
        preExecutionSwitch: { name: "Skip", description: "Skip for test.", check: () => "Not needed." },
        action: { name: "No-op", description: "Must not run.", execute: () => assert.fail("skipped action ran") },
      },
    ],
  };
  const run = await runWorkflow(workflow, { prompt: "do-not-persist-prompt" });
  assert.match(run.id, /^[0-9a-f-]{36}$/);
  assert.equal(run.status, "succeeded");
  const stored: { workflowName: string; status: string; steps: { name: string; status: string }[]; metadata: Record<string, unknown> } = JSON.parse(await readFile(join(testRunsDirectory, `${run.id}.json`), "utf8"));
  assert.equal(stored.workflowName, workflow.name);
  assert.equal(stored.status, "succeeded");
  assert.deepEqual(stored.steps.map(({ name, status }) => [name, status]), [
    ["Record references", "succeeded"], ["Skipped step", "skipped"],
  ]);
  assert.deepEqual(stored.metadata, { beadId: "factory-safe", commitId: "abc123", findingBeadIds: ["factory-finding-1"], qualityReviewSourceFingerprint: "source-tree-hash", "piModel:developer": "test/developer-model", "piModel:reviewer": "test/reviewer-model" });
  assert.ok(!JSON.stringify(stored).includes("do-not-persist"));
  assert.ok((await recentWorkflowRuns(100)).some(({ id }) => id === run.id));

  const failedWorkflow: Workflow<object> = {
    name: "Persist failed step",
    description: "Stores a sanitized step error.",
    startStep: "Fail",
    steps: [{ name: "Fail", description: "Throws a token-bearing error.", action: { name: "Throw", description: "Failure.", execute: () => { throw new Error("provider rejected Bearer super-secret-token"); } } }],
  };
  await assert.rejects(runWorkflow(failedWorkflow), /provider rejected Bearer super-secret-token/);
  const failedRun = (await recentWorkflowRuns(100)).find(({ workflowName }) => workflowName === failedWorkflow.name)!;
  assert.equal(failedRun.status, "failed");
  assert.equal(failedRun.steps[0]?.status, "failed");
  assert.match(failedRun.steps[0]?.error ?? "", /Bearer \[REDACTED\]/);
  assert.ok(!JSON.stringify(failedRun).includes("super-secret-token"));
});

test("run detail displays sanitized attempts and references with manual recovery guidance", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const fingerprint = `${"a".repeat(40)}:${"b".repeat(40)}`;
  const context = testContext(new Map<string, unknown>([
    [BEAD_ID, "factory-detail"],
    [COMMIT_ID, "0123456789abcdef0123456789abcdef01234567"],
    [PROJECT_VALIDATION_EVIDENCE, [{ attempt: 1, sourceFingerprint: fingerprint, sourceStable: true, checks: [{ tool: "tsc", passed: false, summary: "API_TOKEN=run-detail-secret\nBearer run-detail-bearer" }] }]],
    ["prompt", "do-not-display-this-prompt"],
  ]));
  context.id = id;
  context.workflowName = "Implement feature";
  context.status = "failed";
  context.error = "Validation failed Bearer run-detail-error-token";
  context.steps = [{ name: "Validate project", attempt: 1, status: "failed", startedAt: new Date(0).toISOString(), error: "API_TOKEN=run-detail-step-secret", finishedAt: new Date(1000).toISOString() }];
  await persistWorkflowRun(context);
  const lookup = await lookupWorkflowRun(id);
  assert.equal(lookup.status, "found");
  if (lookup.status !== "found") return;
  const detail = formatWorkflowRunDetail(lookup.run);
  assert.match(detail, /Status: failed/);
  assert.match(detail, /Validate project#1: failed/);
  assert.match(detail, /factory-detail/);
  assert.match(detail, /0123456789abcdef0123456789abcdef01234567/);
  assert.match(detail, /Attempt 1/);
  assert.match(detail, /tsc: failed/);
  assert.match(detail, /Next steps \(manual; no automatic resume or changes made\)/);
  assert.match(detail, /git show --stat/);
  assert.ok(!detail.includes("run-detail-secret"));
  assert.ok(!detail.includes("run-detail-bearer"));
  assert.ok(!detail.includes("run-detail-error-token"));
  assert.ok(!detail.includes("run-detail-step-secret"));
  assert.ok(!detail.includes("do-not-display-this-prompt"));

  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", join(process.cwd(), "src", "index.ts"), "show", id], {
    env: { ...process.env, SOFTWARE_FACTORY_RUNS_DIR: testRunsDirectory },
  });
  assert.match(stdout, /Run 00000000-0000-4000-8000-000000000001/);
  assert.ok(!stdout.includes("do-not-display-this-prompt"));
  const { stdout: metrics } = await execFileAsync(process.execPath, ["--import", "tsx", join(process.cwd(), "src", "index.ts"), "metrics", id], {
    env: { ...process.env, SOFTWARE_FACTORY_RUNS_DIR: testRunsDirectory },
  });
  assert.match(metrics, /Metrics for run 00000000-0000-4000-8000-000000000001/);
  assert.match(metrics, /failed: 1 \(100\.0%\)/);
});

test("run lookup distinguishes missing and corrupt records without accepting paths", async () => {
  const missingId = "00000000-0000-4000-8000-000000000002";
  const corruptId = "00000000-0000-4000-8000-000000000003";
  assert.deepEqual(await lookupWorkflowRun(missingId), { status: "missing" });
  await writeFile(join(testRunsDirectory, `${corruptId}.json`), "{broken json");
  assert.deepEqual(await lookupWorkflowRun(corruptId), { status: "corrupt" });
  assert.deepEqual(await lookupWorkflowRun("../../private"), { status: "missing" });
});

test("history rejects non-ISO and invalid-calendar timestamps", async () => {
  const shorthandId = "00000000-0000-4000-8000-000000000004";
  const invalidCalendarId = "00000000-0000-4000-8000-000000000005";
  const context = testContext();
  context.id = shorthandId;
  context.steps = [{ name: "step", attempt: 1, status: "succeeded", startedAt: new Date(0).toISOString(), finishedAt: new Date(1).toISOString() }];
  await persistWorkflowRun(context);
  const shorthand = JSON.parse(await readFile(join(testRunsDirectory, `${shorthandId}.json`), "utf8"));
  shorthand.startedAt = "0";
  await writeFile(join(testRunsDirectory, `${shorthandId}.json`), JSON.stringify(shorthand));
  const invalidCalendar = { ...shorthand, id: invalidCalendarId, startedAt: "2024-02-30T00:00:00.000Z" };
  await writeFile(join(testRunsDirectory, `${invalidCalendarId}.json`), JSON.stringify(invalidCalendar));

  assert.deepEqual(await lookupWorkflowRun(shorthandId), { status: "corrupt" });
  assert.deepEqual(await lookupWorkflowRun(invalidCalendarId), { status: "corrupt" });
  assert.ok(!(await recentWorkflowRuns(100)).some((run) => [shorthandId, invalidCalendarId].includes(run.id)));
});

test("run history creates private directories and files on POSIX", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-run-permissions-"));
  const directory = join(root, "runs");
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = directory;
  try {
    const context = testContext();
    context.id = "private-run";
    await persistWorkflowRun(context);
    const directoryInfo = await stat(directory);
    const fileInfo = await stat(join(directory, `${context.id}.json`));
    assert.equal(directoryInfo.isDirectory(), true);
    assert.equal(fileInfo.isFile(), true);
    if (process.platform !== "win32") {
      assert.equal(directoryInfo.mode & 0o777, 0o700);
      assert.equal(fileInfo.mode & 0o777, 0o600);
    }
  } finally {
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(root, { recursive: true, force: true });
  }
});

test("run history retains at most one hundred records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-run-retention-"));
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = directory;
  try {
    for (let i = 0; i < 101; i++) {
      const context = testContext();
      context.id = `retained-${i}`;
      context.startedAt = new Date(i * 1000).toISOString();
      await persistWorkflowRun(context);
    }
    assert.equal((await recentWorkflowRuns(200)).length, 100);
  } finally {
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent run writes keep history within the retention limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-run-concurrent-retention-"));
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = directory;
  try {
    await Promise.all(Array.from({ length: 120 }, async (_, i) => {
      const context = testContext();
      context.id = `concurrent-${i}`;
      context.startedAt = new Date(i * 1000).toISOString();
      await persistWorkflowRun(context);
    }));
    assert.ok((await recentWorkflowRuns(200)).length <= 100);
  } finally {
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});

test("run-history persistence failures do not change workflow outcomes", async () => {
  const blocker = join(testRunsDirectory, "not-a-directory");
  await writeFile(blocker, "block");
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  const previousWarn = console.warn;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = blocker;
  console.warn = () => {};
  const succeeds: Workflow<object> = {
    name: "Persistence outage success",
    description: "Still succeeds if history cannot be written.",
    startStep: "Done",
    steps: [{ name: "Done", description: "Completes.", action: { name: "Done", description: "No-op.", execute: () => {} } }],
  };
  const fails: Workflow<object> = {
    name: "Persistence outage failure",
    description: "Keeps the original workflow error.",
    startStep: "Fail",
    steps: [{ name: "Fail", description: "Throws.", action: { name: "Throw", description: "Original error.", execute: () => { throw new Error("original workflow failure"); } } }],
  };
  try {
    assert.equal((await runWorkflow(succeeds)).status, "succeeded");
    await assert.rejects(runWorkflow(fails), /original workflow failure/);
  } finally {
    console.warn = previousWarn;
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(blocker, { force: true });
  }
});

test("closed-bead review parses findings, stores them, and creates one linked bug per finding", { skip: process.platform === "win32" ? "POSIX bd fixture is not executable on Windows" : false }, async () => {
  const beads = parseClosedBeads(JSON.stringify([
    { id: "factory-a", title: "Finished feature", description: "Does the thing", status: "closed", acceptance_criteria: "It works" },
    { id: "factory-b", title: "Open issue", description: "Not closed", status: "open" },
  ]));
  assert.deepEqual(beads, [{ id: "factory-a", title: "Finished feature", description: "Does the thing", acceptance_criteria: "It works" }]);
  assert.deepEqual(parseReviewFindings("[]"), []);
  assert.deepEqual(parseReviewFindings('```json\n[{"title":"Missing behavior","description":"Criterion is not implemented"}]\n```'), [
    { title: "Missing behavior", description: "Criterion is not implemented" },
  ]);
  assert.throws(() => parseReviewFindings('[{"title":"","description":"No title"}]'), /JSON array of findings/);

  const path = await mkdtemp(join(tmpdir(), "fake-bd-review-"));
  const bin = join(path, "bin");
  const log = join(path, "commands");
  await mkdir(bin);
  await writeFile(join(bin, "bd"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$COMMAND_LOG"\ncase " $* " in\n  *' show '* ) echo '{"factory-a":[]}' ;;\n  *' list '*) echo '[]' ;;\n  *' create '*) count=0; [ -f "$COUNT_FILE" ] && count=$(cat "$COUNT_FILE"); count=$((count + 1)); echo "$count" > "$COUNT_FILE"; echo "factory-finding-$count" ;;\nesac\n`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.COMMAND_LOG = log;
  process.env.COUNT_FILE = join(path, "count");
  try {
    const bead = { id: "factory-a", title: "Finished feature", description: "Does the thing", acceptance_criteria: "It works" };
    const model = { model: {}, modelRuntime: {} };
    const options = { repositoryPath: path, bead, findings: [], context: testContext(new Map<string, unknown>([[piModelKey(REVIEWER_MODEL), model]])) };
    let called = false;
    await reviewClosedBeadAction(async (repositoryPath, selected, selectedModel) => {
      called = true;
      assert.equal(repositoryPath, path);
      assert.deepEqual(selected, bead);
      assert.equal(selectedModel, model);
      return [{ title: "Missing one", description: "One criterion is missing" }, { title: "Missing two", description: "Another criterion is missing" }];
    }).execute(options);
    assert.equal(called, true);
    assert.equal(options.findings.length, 2);
    await createFindingBeadsAction(async () => "new").execute(options);
    const commands = (await readFile(log, "utf8")).trim().split("\n");
    const creates = commands.filter((command) => command.includes("create"));
    assert.equal(creates.length, 2);
    assert.equal(commands.filter((command) => command.includes("list") && command.includes("--external-ref")).length, 2);
    assert.ok(creates.every((command) => command.includes("-C " + path) && command.includes("--type bug") && command.includes("--deps discovered-from:factory-a") && command.includes("--external-ref") && command.includes("--silent")));
    assert.match(creates[0]!, /Missing one/);
    assert.match(creates[1]!, /Missing two/);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.COMMAND_LOG;
    delete process.env.COUNT_FILE;
    await rm(path, { recursive: true, force: true });
  }
});

test("finding bead retries recover existing issues after partial creation", { skip: process.platform === "win32" ? "POSIX bd fixture is not executable on Windows" : false }, async () => {
  const path = await mkdtemp(join(tmpdir(), "fake-bd-recovery-"));
  const bin = join(path, "bin");
  const stateFile = join(path, "state.json");
  const log = join(path, "commands");
  await mkdir(bin);
  await writeFile(stateFile, "[]");
  await writeFile(join(bin, "bd"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const value = (key) => args[args.indexOf(key) + 1];
const state = JSON.parse(fs.readFileSync(process.env.BD_STATE, "utf8"));
fs.appendFileSync(process.env.COMMAND_LOG, args.join(" ") + "\\n");
if (args.includes("show")) {
  const sourceId = args[args.indexOf("show") + 1];
  const refs = state.filter((item) => item.sourceId === sourceId).map(({ id, title, description }) => ({ id, title, description, issue_type: "bug", dependency_type: "discovered-from" }));
  console.log(JSON.stringify({ [sourceId]: refs }));
} else if (args.includes("list")) {
  console.log(JSON.stringify(state.filter((item) => item.externalRef === value("--external-ref")).map(({ id }) => ({ id }))));
} else if (args.includes("create")) {
  if (value("--title") === "Second finding" && process.env.FAIL_SECOND === "1") { process.stderr.write("simulated second-create failure"); process.exit(1); }
  const id = "factory-finding-" + (state.length + 1);
  state.push({ id, externalRef: value("--external-ref"), sourceId: value("--deps").split(":")[1], title: value("--title"), description: value("--description") });
  fs.writeFileSync(process.env.BD_STATE, JSON.stringify(state));
  console.log(id);
}
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.BD_STATE = stateFile;
  process.env.COMMAND_LOG = log;
  process.env.FAIL_SECOND = "1";
  try {
    const bead = { id: "factory-source", title: "Source", description: "", acceptance_criteria: "" };
    const findings = [
      { title: "First finding", description: "First gap" },
      { title: "Second finding", description: "Second gap" },
    ];
    const firstContext = testContext();
    firstContext.id = "partial-finding-run";
    const firstOptions = { repositoryPath: path, bead, findings, context: firstContext };
    const action = createFindingBeadsAction(async (finding, existing) => {
      if (finding.title === "First finding, rephrased") {
        assert.deepEqual(existing, [{ id: "factory-finding-1", title: "First finding", description: "First gap" }]);
        return existing[0]!.id;
      }
      return "new";
    });
    await assert.rejects(async () => action.execute(firstOptions), /created or recovered: factory-finding-1/);
    assert.deepEqual(firstContext.metadata.get(FINDING_BEAD_IDS), ["factory-finding-1"]);
    const savedPartial = (await recentWorkflowRuns(100)).find(({ id }) => id === firstContext.id);
    assert.deepEqual(savedPartial?.metadata.findingBeadIds, ["factory-finding-1"]);

    delete process.env.FAIL_SECOND;
    const retryContext = testContext();
    retryContext.id = "retried-finding-run";
    const retryFindings = [{ title: "First finding, rephrased", description: "The first gap, stated differently" }, findings[1]!];
    await action.execute({ ...firstOptions, findings: retryFindings, context: retryContext });
    assert.deepEqual(retryContext.metadata.get(FINDING_BEAD_IDS), ["factory-finding-1", "factory-finding-2"]);
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).length, 2);
    const commands = (await readFile(log, "utf8")).trim().split("\n");
    assert.equal(commands.filter((command) => command.includes(" create ")).length, 3);
    assert.equal(commands.filter((command) => command.includes(" list ")).length, 4);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.BD_STATE;
    delete process.env.COMMAND_LOG;
    delete process.env.FAIL_SECOND;
    await rm(path, { recursive: true, force: true });
  }
});

test("post-commit bead close recovery verifies state before retrying", { skip: process.platform === "win32" ? "POSIX bd fixture is not executable on Windows" : false }, async () => {
  const path = await mkdtemp(join(tmpdir(), "fake-bd-close-recovery-"));
  const bin = join(path, "bin");
  const stateFile = join(path, "state.json");
  const log = join(path, "commands");
  const repositoryPath = await makeRepository();
  await mkdir(bin);
  await writeFile(stateFile, JSON.stringify({ id: "factory-close", status: "open", closeCalls: 0, failOnce: true }));
  await writeFile(join(bin, "bd"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.BD_STATE, "utf8"));
fs.appendFileSync(process.env.COMMAND_LOG, args.join(" ") + "\\n");
if (args.includes("show")) console.log(JSON.stringify([{ id: state.id, status: state.status }]));
if (args.includes("close")) {
  state.closeCalls++;
  state.status = "closed";
  const fail = state.failOnce;
  state.failOnce = false;
  fs.writeFileSync(process.env.BD_STATE, JSON.stringify(state));
  if (fail) { process.stderr.write("simulated lost close response"); process.exit(1); }
}
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.BD_STATE = stateFile;
  process.env.COMMAND_LOG = log;
  try {
    await writeFile(join(repositoryPath, "feature.txt"), "implemented\n");
    const initialMetadata = await verifiedSourceMetadata(repositoryPath);
    initialMetadata.set(BEAD_ID, "factory-close");
    let context: WorkflowContext | undefined;
    const workflow: Workflow<{ prompt: string; repositoryPath: string }> = {
      name: "Post-commit recovery",
      description: "Keeps the commit reference if bead closure fails.",
      startStep: "Commit",
      initialMetadata,
      steps: [
        { name: "Commit", description: "Commits changes.", action: { name: "Commit", description: "Uses normal commit action.", execute: async (options) => { context = options.context; await commitAction.execute(options); } }, next: "Close feature bead" },
        { name: "Close feature bead", description: "Closes after commit.", action: closeBeadAction },
      ],
    };
    await assert.rejects(runWorkflow(workflow, { prompt: "Add recoverable feature", repositoryPath }), /simulated lost close response/);
    assert.ok(context);
    const partial = (await recentWorkflowRuns(100)).find(({ id }) => id === context!.id)!;
    assert.equal(partial.status, "failed");
    assert.equal(partial.metadata.beadId, "factory-close");
    assert.equal(typeof partial.metadata.commitId, "string");
    assert.equal(partial.steps.find(({ name }) => name === "Close feature bead")?.status, "failed");

    await closeBeadAction.execute({ prompt: "Add recoverable feature", repositoryPath, context: context! });
    assert.equal(context!.metadata.get(BEAD_CLOSED), true);
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).closeCalls, 1);
    assert.equal((await recentWorkflowRuns(100)).find(({ id }) => id === context!.id)?.metadata.beadClosed, true);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.BD_STATE;
    delete process.env.COMMAND_LOG;
    await rm(path, { recursive: true, force: true });
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("review workflow is available alongside feature implementation", () => {
  assert.ok(availableWorkflows.includes(reviewWorkflow));
  assert.deepEqual(reviewWorkflow.steps.map(({ name }) => name), [
    "Choose repository", "Choose closed bead", "Select reviewer model", "Review implementation", "Approve findings", "Create finding beads",
  ]);
  assert.ok(reviewWorkflow.steps.at(-1)?.preExecutionSwitch);
});

test("Beads checks and actions use repository-scoped commands and metadata", { skip: process.platform === "win32" ? "POSIX bd fixture is not executable on Windows" : false }, async () => {
  const path = await mkdtemp(join(tmpdir(), "fake-bd-"));
  const bin = join(path, "bin");
  const marker = join(path, "enabled");
  const log = join(path, "commands");
  await mkdir(bin);
  await writeFile(join(bin, "bd"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$COMMAND_LOG"\ncase "$*" in\n  *where*) if [ -f "$BEADS_MARKER" ]; then exit 0; else echo 'no beads project found' >&2; exit 1; fi ;;\n  *list*) if [ -f "$BEAD_CREATED" ]; then echo '[{"id":"factory-abc","status":"open"}]'; else echo '[]'; fi ;;\n  *create*) touch "$BEAD_CREATED"; echo factory-abc ;;\n  *show*) echo '[{"id":"factory-abc","status":"open"}]' ;;\nesac\n`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.BEADS_MARKER = marker;
  process.env.BEAD_CREATED = join(path, "created");
  process.env.COMMAND_LOG = log;
  try {
    const options = { prompt: "Add a thing", repositoryPath: path, context: testContext() };
    assert.equal(typeof await beadsEnabledCheck.check(options), "string");
    await writeFile(marker, "enabled");
    assert.equal(await beadsEnabledCheck.check(options), true);
    options.context.metadata.set(BEADS_ENABLED, true);
    await createBeadAction.execute(options);
    assert.equal(options.context.metadata.get(BEAD_ID), "factory-abc");
    const recoveredContext = testContext();
    await createBeadAction.execute({ ...options, context: recoveredContext });
    assert.equal(recoveredContext.metadata.get(BEAD_ID), "factory-abc");
    await closeBeadAction.execute(options);
    assert.equal(options.context.metadata.get(BEAD_CLOSED), true);
    const commands = await readFile(log, "utf8");
    assert.equal((commands.match(/create --title/g) ?? []).length, 1);
    assert.match(commands, /-C .* create --title Add a thing --description Add a thing --type feature --external-ref software-factory-feature:/);
    assert.match(commands, /-C .* list --all --external-ref software-factory-feature:/);
    assert.match(commands, /-C .* show factory-abc --json/);
    assert.match(commands, /-C .* close factory-abc --reason Implemented and committed by software factory/);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.BEADS_MARKER;
    delete process.env.BEAD_CREATED;
    delete process.env.COMMAND_LOG;
    await rm(path, { recursive: true, force: true });
  }
});

test("repository checks validate Git without requiring review targets to be clean", async () => {
  const path = await makeRepository();
  const context = testContext();
  try {
    assert.equal(await reviewRepositoryCheck.check({ repositoryPath: path, context }), true);
    assert.equal(await cleanRepositoryCheck.check({ repositoryPath: path, prompt: "Feature", context }), true);
    await writeFile(join(path, "dirty.txt"), "dirty");
    assert.equal(await reviewRepositoryCheck.check({ repositoryPath: path, context }), true);
    assert.match(String(await cleanRepositoryCheck.check({ repositoryPath: path, prompt: "Feature", context })), /uncommitted changes/);
    assert.equal(context.metadata.size, 0);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("source changes after validation fail the commit gate and direct commit action", async () => {
  const path = await makeRepository();
  try {
    await writeFile(join(path, "feature.txt"), "reviewed\n");
    const fingerprint = await workingTreeFingerprint(path);
    const context = testContext(new Map([
      [QUALITY_REVIEW_SOURCE, fingerprint],
      [REQUEST_REVIEW_SOURCE, fingerprint],
      [VALIDATED_SOURCE, fingerprint],
    ]));
    assert.equal(await sourceSnapshotCurrentCheck.check({ repositoryPath: path, context }), true);
    const { stdout: originalHead } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    await writeFile(join(path, "feature.txt"), "changed after checks\n");
    assert.match(String(await sourceSnapshotCurrentCheck.check({ repositoryPath: path, context })), /changed after review or validation/);
    await assert.rejects(async () => commitAction.execute({ prompt: "Add feature", repositoryPath: path, context }), /Source changed since review or validation/);
    const { stdout: headAfter } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    assert.equal(headAfter, originalHead);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("commit action creates a Conventional Commit with the metadata bead ID", async () => {
  const path = await makeRepository();
  try {
    assert.equal(conventionalCommitMessage("Add profile settings"), "feat: add profile settings");
    assert.equal(conventionalCommitMessage("Add profile settings", "factory-abc"), "feat: add profile settings (factory-abc)");
    await writeFile(join(path, "feature.txt"), "done");
    const metadata = await verifiedSourceMetadata(path);
    metadata.set(BEAD_ID, "factory-abc");
    const context = testContext(metadata);
    await commitAction.execute({ prompt: "Add profile settings", repositoryPath: path, context });
    const { stdout } = await execFileAsync("git", ["-C", path, "log", "-1", "--format=%s"]);
    assert.equal(stdout.trim(), "feat: add profile settings (factory-abc)");
    const { stdout: commitId } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    assert.equal(context.metadata.get(COMMIT_ID), commitId.trim());
    await commitAction.execute({ prompt: "Add profile settings", repositoryPath: path, context });
    const { stdout: headAfterRetry } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    assert.equal(headAfterRetry.trim(), commitId.trim());
    const freshMetadata = await verifiedSourceMetadata(path);
    freshMetadata.set(BEAD_ID, "factory-abc");
    const freshContext = testContext(freshMetadata);
    await assert.rejects(async () => commitAction.execute({ prompt: "No changes", repositoryPath: path, context: freshContext }), /no changes to commit/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
