import assert from "node:assert/strict";
import { z } from "zod";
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
import { createFindingBeadsAction } from "../src/workflow/actions/create-finding-beads.js";
import { parseReviewFindings, reviewClosedBeadAction, REVIEW_FINDINGS } from "../src/workflow/actions/review-closed-bead.js";
import { parseClosedBeads } from "../src/workflow/actions/select-closed-bead.js";
import { reviewFeatureAction } from "../src/workflow/actions/review-feature.js";
import { beadsEnabledCheck } from "../src/workflow/checks/beads-enabled.js";
import { cleanRepositoryCheck } from "../src/workflow/checks/clean-repository.js";
import { sourceSnapshotCurrentCheck } from "../src/workflow/checks/source-snapshot-current.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";
import { reviewRepositoryCheck } from "../src/workflow/checks/review-repository.js";
import { reviewApprovedCheck } from "../src/workflow/checks/review-approved.js";
import { reviewRetryLimitCheck } from "../src/workflow/checks/review-retry-limit.js";
import { BEAD_CLOSED, BEAD_ID, BEADS_ENABLED, COMMIT_ID, DEVELOPER_MODEL, FINDING_BEAD_IDS, getReviewFeedback, LAST_REVIEW_FEEDBACK, piModelKey, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, PROJECT_VALIDATION_EVIDENCE, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED, REVIEWER_MODEL, REVIEW_RETRIES, TECHNOLOGY_COMMAND_EVIDENCE, VALIDATED_SOURCE } from "../src/workflow/metadata.js";
import { getPiModel, selectModelAction, type PiSelection } from "../src/workflow/actions/select-model.js";
import { selectModelStep } from "../src/workflow/steps/triage/select-model.js";
import { readOnlyReviewSessionOptions } from "../src/workflow/actions/review-session-options.js";
import { createGradleStep, createTechnologySteps } from "../src/workflow/steps/code/technology-commands.js";
import { createKmpApkBuildStep, createKmpApkPushStep } from "../src/workflow/steps/code/kmp-android.js";
import { pushApkToDevices } from "../src/integrations/kmp-android.js";
import { formatWorkflowGraph, formatWorkflowRunDetail } from "../src/workflow/presentation.js";
import { runWorkflow } from "../src/workflow/runner.js";
import { checkpointWorkflowRun, lookupWorkflowRun, persistWorkflowRun, recentWorkflowRuns } from "../src/workflow/run-store.js";
import type { Action, Check, Workflow, WorkflowContext } from "../src/workflow/types.js";
import { createTestAction, createTestCheck, invokeAction, invokeCheck } from "./workflow-contract-helpers.js";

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


test("documentation review covers the project, not only working-tree changes", () => {
  const prompt = documentationReviewPrompt("Project rules");
  assert.match(prompt, /Review the project as a whole/);
  assert.match(prompt, /documentation and the relevant source, configuration, and tests/);
  assert.match(prompt, /not just current working-tree changes/);
  assert.match(prompt, /Do not modify code/);
  assert.match(prompt, /Project rules/);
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
        action: {
          id: "record-implementation-prompt",
          inputSchema: z.object({ prompt: z.string() }),
          contextSchema: z.object({
            [QUALITY_REVIEW_FEEDBACK]: z.array(z.string()).optional(),
            [REQUEST_REVIEW_FEEDBACK]: z.array(z.string()).optional(),
          }),
          describe: () => ({ title: "Record implementation prompt", summary: "Builds the implementation prompt.", description: "Records each prompt with reviewer feedback.", resultSchema: { type: "null" }, effects: [], credentials: [], requiredTools: [] }),
          run({ prompt }, context) {
            prompts.push(implementationPrompt(prompt, getReviewFeedback(new Map(Object.entries(context)))));
            return null;
          },
        },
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
      { name: "Commit", description: "Runs after both reviews approve.", action: createTestAction("commit", () => { commits++; }) },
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
  await invokeAction(reviewFeatureAction("quality", async () => "OK", async () => (++calls === 1 ? "before-review" : "after-review")), {
    prompt: "Add feature", repositoryPath: "/tmp",
  }, context);
  assert.equal(context.metadata.has(QUALITY_REVIEW_SOURCE), false);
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
      { name: "Develop", description: "Implementation attempt.", action: createTestAction("develop", () => { developments++; }), next: "Quality review" },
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
      { name: "Commit", description: "Must not run.", action: createTestAction("commit", () => assert.fail("must not commit")) },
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
        preExecutionSwitch: createTestCheck("disabled", () => "Feature disabled."),
        action: createTestAction("must-skip", () => { executed.push("skip"); }),
        next: "Next step",
      },
      { name: "Next step", description: "Continues after the optional step is skipped.", action: createTestAction("continue", () => { executed.push("next"); }) },
    ],
  };
  await runWorkflow(workflow, {});
  assert.deepEqual(executed, ["next"]);
});

test("workflow actions and checks validate schema-derived input and metadata context", async () => {
  const inputSchema = z.object({ value: z.string() });
  const contextSchema = z.object({ expectedResult: z.string() });
  const action: Action<object, typeof inputSchema, typeof contextSchema> = {
    id: "consume-result",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Consume result",
      summary: "Consumes a validated value.",
      description: "Confirms executable types are schema-derived.",
      resultSchema: { type: "null" },
      effects: [],
      credentials: [],
      requiredTools: [],
    }),
    run(input, context, runtime) {
      const typedInput: z.input<typeof inputSchema> = input;
      const typedContext: z.input<typeof contextSchema> = context;
      assert.equal(typedInput.value, "valid");
      assert.equal(typedContext.expectedResult, "valid");
      runtime!.workflowContext.metadata.set("actionRan", true);
      return null;
    },
  };
  const check: Check<object, typeof inputSchema, typeof contextSchema> = {
    id: "check-result",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Check result",
      summary: "Checks validated values.",
      description: "Confirms check argument types are schema-derived.",
      resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] },
      effects: [],
      credentials: [],
      requiredTools: [],
    }),
    evaluate(input, context) {
      const typedInput: z.input<typeof inputSchema> = input;
      const typedContext: z.input<typeof contextSchema> = context;
      return typedInput.value === typedContext.expectedResult ? true : "values differ";
    },
  };
  type Equal<Left, Right> =
    (<Value>() => Value extends Left ? 1 : 2) extends
      (<Value>() => Value extends Right ? 1 : 2) ? true : false;
  type Assert<Value extends true> = Value;
  type ActionInputMatchesSchema = Assert<Equal<Parameters<typeof action.run>[0], z.input<typeof inputSchema>>>;
  type ActionContextMatchesSchema = Assert<Equal<Parameters<typeof action.run>[1], z.input<typeof contextSchema>>>;
  type CheckInputMatchesSchema = Assert<Equal<Parameters<typeof check.evaluate>[0], z.input<typeof inputSchema>>>;
  type CheckContextMatchesSchema = Assert<Equal<Parameters<typeof check.evaluate>[1], z.input<typeof contextSchema>>>;
  const schemaArgumentContracts: [
    ActionInputMatchesSchema,
    ActionContextMatchesSchema,
    CheckInputMatchesSchema,
    CheckContextMatchesSchema,
  ] = [true, true, true, true];
  void schemaArgumentContracts;
  const workflow: Workflow<{ value: string }> = {
    name: "Schema boundary",
    description: "Validates executable operation inputs and metadata.",
    startStep: "Run action",
    initialMetadata: new Map([["expectedResult", "valid"]]),
    steps: [{
      name: "Run action",
      description: "Runs with validated data.",
      action,
      postExecutionGate: check,
    }],
  };

  await assert.rejects(runWorkflow(workflow, { value: 1 } as never), /Input for "Consume result" does not match its Zod schema/);
  await assert.rejects(runWorkflow({ ...workflow, initialMetadata: new Map([["expectedResult", 1]]) }, { value: "valid" }), /Context for "Consume result" does not match its Zod schema/);
  const checkWorkflow: Workflow<{ value: string }> = {
    ...workflow,
    startStep: "Check result",
    steps: [{ name: "Check result", description: "Checks validated data.", preExecutionGate: check }],
  };
  await assert.rejects(runWorkflow({ ...checkWorkflow, initialMetadata: new Map([["expectedResult", 1]]) }, { value: "valid" }), /Context for "Check result" does not match its Zod schema/);
  await assert.rejects(runWorkflow(checkWorkflow, { value: 1 } as never), /Input for "Check result" does not match its Zod schema/);
  await assert.rejects(runWorkflow(checkWorkflow, { value: "mismatch" }), /Gate "Check result" failed: values differ/);

  const valid = await runWorkflow(workflow, { value: "valid" });
  assert.equal(valid.metadata.get("actionRan"), true);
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
      preExecutionGate: createTestCheck("precondition", () => "precondition missing", "Precondition"),
      action: createTestAction("action", () => { events.push("action"); }),
    }],
  };
  await assert.rejects(runWorkflow(preGate, {}), /Precondition.*precondition missing/);
  assert.equal(events.length, 0);

  const postInputSchema = z.object({});
  const postContextSchema = z.object({ complete: z.boolean() });
  const postAction: Action<object, typeof postInputSchema, typeof postInputSchema> = {
    id: "post-action",
    inputSchema: postInputSchema,
    contextSchema: postInputSchema,
    describe: () => ({ title: "Action", summary: "Runs first.", description: "Writes completion state.", resultSchema: { type: "null" }, effects: [], credentials: [], requiredTools: [] }),
    run(_input, _context, runtime) { runtime!.workflowContext.metadata.set("complete", true); events.push("action"); return null; },
  };
  const postCheck: Check<object, typeof postInputSchema, typeof postContextSchema> = {
    id: "postcondition",
    inputSchema: postInputSchema,
    contextSchema: postContextSchema,
    describe: () => ({ title: "Postcondition", summary: "Validates completion.", description: "Must pass after the action.", resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] }, effects: [], credentials: [], requiredTools: [] }),
    evaluate(_input, { complete }) { events.push(complete ? "check-complete" : "check-incomplete"); return "postcondition missing"; },
  };
  const postGate: Workflow<object> = {
    name: "Post-gate test",
    description: "A failed post-gate reports after action and sees metadata written by the action.",
    startStep: "Checked",
    steps: [{
      name: "Checked",
      description: "Validates its result.",
      action: postAction,
      postExecutionGate: postCheck,
    }],
  };
  await assert.rejects(runWorkflow(postGate, {}), /Postcondition.*postcondition missing/);
  assert.deepEqual(events, ["action", "check-complete"]);
});

test("actions write metadata for later checks and actions", async () => {
  const seen: string[] = [];
  const emptyInput = z.object({});
  const promptContext = z.object({ prompt: z.string() });
  const collectPrompt: Action<object, typeof emptyInput, typeof emptyInput> = {
    id: "collect-prompt",
    inputSchema: emptyInput,
    contextSchema: emptyInput,
    describe: () => ({ title: "Collect prompt", summary: "Writes prompt metadata.", description: "Stores the prompt in workflow metadata.", resultSchema: { type: "null" }, effects: [], credentials: [], requiredTools: [] }),
    run(_input, _context, runtime) { runtime!.workflowContext.metadata.set("prompt", "A feature"); return null; },
  };
  const promptCheck: Check<object, typeof emptyInput, typeof promptContext> = {
    id: "prompt-present",
    inputSchema: emptyInput,
    contextSchema: promptContext,
    describe: () => ({ title: "Prompt present", summary: "Requires a prompt.", description: "Checks for collected prompt metadata.", resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] }, effects: [], credentials: [], requiredTools: [] }),
    evaluate(_input, { prompt }) { seen.push(prompt); return true; },
  };
  const recordPrompt: Action<object, typeof emptyInput, typeof promptContext> = {
    id: "record-prompt",
    inputSchema: emptyInput,
    contextSchema: promptContext,
    describe: () => ({ title: "Record prompt", summary: "Records prompt use.", description: "Captures the prompt passed from metadata.", resultSchema: { type: "null" }, effects: [], credentials: [], requiredTools: [] }),
    run(_input, { prompt }) { seen.push(prompt); return null; },
  };
  const workflow: Workflow<object> = {
    name: "Input flow",
    description: "Collects metadata before using it.",
    startStep: "Input",
    steps: [
      { name: "Input", description: "Collects prompt.", action: collectPrompt, next: "Use input" },
      { name: "Use input", description: "Reads collected prompt.", preExecutionGate: promptCheck, action: recordPrompt },
    ],
  };
  await runWorkflow(workflow, {});
  assert.deepEqual(seen, ["A feature", "A feature"]);
});


test("technology command utilities invoke explicit technology commands without project-tool autodetection", async () => {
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
    ] as const);
    for (const [technology, commands] of expected) {
      const called: [string, string[]][] = [];
      const context = testContext();
      for (const step of createTechnologySteps(technology, { run: async (file, args) => { called.push([file, args]); return { exitCode: 0 }; } })) {
        await invokeAction(step.action!, { repositoryPath }, context);
      }
      assert.deepEqual(called, commands, technology);
      assert.equal(context.metadata.has(VALIDATED_SOURCE), false, technology);
      assert.deepEqual((context.metadata.get(TECHNOLOGY_COMMAND_EVIDENCE) as { exitCode: number }[]).map((entry) => entry.exitCode), commands.map(() => 0));
    }
    const failedContext = testContext();
    await assert.rejects(async () => invokeAction(createTechnologySteps("npm", { run: async () => ({ exitCode: 1, stderr: "build broke" }) })[0]!.action!, { repositoryPath }, failedContext), /npm build failed/);
    assert.equal(failedContext.metadata.has(VALIDATED_SOURCE), false);
  } finally { await rm(repositoryPath, { recursive: true, force: true }); }
});

test("technology command rejects evidence when source changes during a successful build", async () => {
  const repositoryPath = await makeRepository();
  try {
    const context = testContext();
    const step = createGradleStep(":app:assembleDebug", { run: async () => {
      await writeFile(join(repositoryPath, "README.md"), "changed during build\n");
      return { exitCode: 0 };
    } });
    await assert.rejects(async () => invokeAction(step.action!, { repositoryPath }, context), /changed the source tree/);
    assert.equal(context.metadata.has(TECHNOLOGY_COMMAND_EVIDENCE), false);
  } finally { await rm(repositoryPath, { recursive: true, force: true }); }
});

test("generic Gradle task step runs the requested action through the project wrapper", async () => {
  const repositoryPath = await makeRepository();
  await writeFile(join(repositoryPath, "gradlew"), "");
  await writeFile(join(repositoryPath, "gradlew.bat"), "");
  try {
    const called: [string, string[], string][] = [];
    const step = createGradleStep(":app:assembleDebug", {
      run: async (file, args, cwd) => {
        called.push([file, args, cwd]);
        return { exitCode: 0 };
      },
    });
    const context = testContext();
    await invokeAction(step.action!, { repositoryPath }, context);
    assert.equal(step.name, "Gradle :app:assembleDebug");
    assert.deepEqual(called, [[process.platform === "win32" ? "gradlew.bat" : "./gradlew", [":app:assembleDebug"], repositoryPath]]);
    assert.equal(context.metadata.has(VALIDATED_SOURCE), false);
    const fingerprint = await workingTreeFingerprint(repositoryPath);
    context.metadata.set(QUALITY_REVIEW_SOURCE, fingerprint);
    context.metadata.set(REQUEST_REVIEW_SOURCE, fingerprint);
    assert.notEqual(await invokeCheck(sourceSnapshotCurrentCheck, { repositoryPath }, context), true);

    const invalidStep = createGradleStep("assemble && echo unsafe", {
      run: async (file, args, cwd) => {
        called.push([file, args, cwd]);
        return { exitCode: 0 };
      },
    });
    await assert.rejects(async () => invokeAction(invalidStep.action!, { repositoryPath }, context), /Gradle action must be a task name/);
    assert.equal(called.length, 1);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("KMP APK steps build the selected task and mutate only explicitly authorized serials", async () => {
  const repositoryPath = await makeRepository();
  try {
    const calls: [string, string[]][] = [];
    let authorized: readonly { operation: string; serial: string }[] = [];
    const runtime = { run: async (file: string, args: string[]) => {
      calls.push([file, args]);
      return { exitCode: 0, stdout: args[0] === "devices" ? "List of devices attached\nserial-1\tdevice\nserial-2\tdevice\noffline-1\toffline\n" : "" };
    } };
    const authorize = async (requests: readonly { operation: string; serial: string }[]) => {
      authorized = requests;
      return "allow" as const;
    };
    await invokeAction(createKmpApkBuildStep(":app:assembleDebug", runtime).action!, { repositoryPath }, testContext());
    await invokeAction(createKmpApkPushStep("app/build/my app.apk", ["serial-2"], authorize, false, runtime).action!, { repositoryPath }, testContext());
    assert.deepEqual(calls, [
      ["gradle", [":app:assembleDebug"]],
      ["adb", ["devices"]],
      ["adb", ["-s", "serial-2", "push", join(repositoryPath, "app/build/my app.apk"), "/data/local/tmp/my app.apk"]],
    ]);
    assert.deepEqual(authorized, [{ operation: "push-apk", serial: "serial-2", apkPath: join(repositoryPath, "app/build/my app.apk"), destination: "/data/local/tmp/my app.apk" }]);
  } finally { await rm(repositoryPath, { recursive: true, force: true }); }
});

test("APK push rejects unselected devices and reports transfer failures", async () => {
  const authorize = async () => "allow" as const;
  await assert.rejects(pushApkToDevices(".", "app.apk", ["x"], authorize, false, { run: async () => ({ exitCode: 0, stdout: "List of devices attached\nx\tunauthorized\n" }) }), /not connected and authorized/u);
  await assert.rejects(pushApkToDevices(".", "app.apk", ["x"], authorize, false, { run: async (_file, args) => args[0] === "devices" ? { exitCode: 0, stdout: "x\tdevice\n" } : { exitCode: 1, stderr: "permission denied" } }), /ADB push to x failed.*[\s\S]*permission denied/u);
});

test("KMP APK installation is authorized separately and reports installation failures", async () => {
  const calls: string[][] = [];
  let authorized: readonly { operation: string; serial: string }[] = [];
  const runtime = { run: async (_file: string, args: string[]) => {
    calls.push(args);
    return { exitCode: 0, stdout: args[0] === "devices" ? "one\tdevice\ntwo\tdevice\n" : "" };
  } };
  const authorize = async (requests: readonly { operation: string; serial: string }[]) => {
    authorized = requests;
    return "allow" as const;
  };
  await invokeAction(createKmpApkPushStep("my app.apk", ["one"], authorize, true, runtime).action!, { repositoryPath: process.cwd() }, testContext());
  const source = join(process.cwd(), "my app.apk");
  assert.deepEqual(calls, [
    ["devices"],
    ["-s", "one", "push", source, "/data/local/tmp/my app.apk"],
    ["-s", "one", "install", "-r", source],
  ]);
  assert.deepEqual(authorized.map(({ operation, serial }) => [operation, serial]), [["push-apk", "one"], ["install-apk", "one"]]);
  await assert.rejects(pushApkToDevices(".", "app.apk", ["one"], authorize, true, { run: async (_file, args) => args[0] === "devices" ? { exitCode: 0, stdout: "one\tdevice\n" } : args[2] === "install" ? { exitCode: 1, stderr: "installation denied" } : { exitCode: 0 } }), /ADB install on one failed[\s\S]*installation denied/u);
});

test("APK mutations require authorization for all selected devices before changing any device", async () => {
  const calls: string[][] = [];
  await assert.rejects(pushApkToDevices(".", "app.apk", ["first", "second"], async (requests) => {
    assert.equal(requests.length, 4);
    return "deny";
  }, true, { run: async (_file, args) => { calls.push(args); return { exitCode: 0, stdout: args[0] === "devices" ? "first\tdevice\nsecond\tdevice\n" : "" }; } }), /not authorized/u);
  assert.deepEqual(calls, [["devices"]]);
});

test("APK installation failure leaves earlier authorized device changes and does not retry", async () => {
  const calls: string[][] = [];
  await assert.rejects(pushApkToDevices(".", "app.apk", ["first", "second"], async () => "allow", true, { run: async (_file, args) => {
    calls.push(args);
    if (args[0] === "devices") return { exitCode: 0, stdout: "first\tdevice\nsecond\tdevice\n" };
    if (args[1] === "second" && args[2] === "install") return { exitCode: 1, stderr: "connection lost" };
    return { exitCode: 0 };
  } }), /ADB install on second failed[\s\S]*connection lost/u);
  assert.deepEqual(calls.map((args) => args[0] === "devices" ? "devices" : `${args[1]}:${args[2]}`), [
    "devices", "first:push", "first:install", "second:push", "second:install",
  ]);
});

test("an ADB install timeout stops at the ambiguous device without retrying or touching later devices", async () => {
  const calls: string[][] = [];
  await assert.rejects(
    pushApkToDevices(".", "app.apk", ["one", "two"], async () => "allow", true, {
      run: async (_file, args) => {
        calls.push(args);
        if (args[0] === "devices") return { exitCode: 0, stdout: "one\tdevice\ntwo\tdevice\n" };
        if (args[2] === "install") return { exitCode: 1, timedOut: true, stderr: "connection lost" };
        return { exitCode: 0 };
      },
    }),
    /ADB install on one timed out/u,
  );
  assert.deepEqual(calls.map((args) => args[0] === "devices" ? "devices" : `${args[1]}:${args[2]}`), [
    "devices", "one:push", "one:install",
  ]);
});


test("model selection steps store independent models by role identifier", async () => {
  const context = testContext();
  const developerModel = { model: { id: "developer-model" }, modelRuntime: {} } as unknown as PiSelection;
  const reviewerModel = { model: { id: "reviewer-model" }, modelRuntime: {} } as unknown as PiSelection;
  await invokeAction(selectModelAction(DEVELOPER_MODEL, async () => developerModel), {}, context);
  await invokeAction(selectModelAction(REVIEWER_MODEL, async () => reviewerModel), {}, context);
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

test("workflow graph formatter displays steps and routes", () => {
  const workflow: Workflow<object> = {
    name: "Repository checks",
    description: "Runs two explicit operations.",
    startStep: "Inspect",
    steps: [
      { name: "Inspect", description: "Inspect the repository.", action: createTestAction("inspect"), next: "Validate" },
      { name: "Validate", description: "Validate the result.", action: createTestAction("validate") },
    ],
  };
  const graph = formatWorkflowGraph(workflow);
  assert.match(graph, /Repository checks/);
  assert.match(graph, /Inspect the repository/);
  assert.match(graph, /Next: Validate/);
});

test("workflow validates graph targets and bounds accidental graph cycles", async () => {
  const missing: Workflow<object> = {
    name: "Missing target",
    description: "A route must name a step.",
    startStep: "Step",
    steps: [{ name: "Step", description: "Invalid edge.", action: createTestAction("action"), next: "Unknown" }],
  };
  await assert.rejects(runWorkflow(missing, {}), /routes to unknown step/);
  let visits = 0;
  const cyclic: Workflow<object> = {
    name: "Cycle",
    description: "Graphs may cycle but execution is bounded.",
    startStep: "Repeat",
    maxStepExecutions: 2,
    steps: [{ name: "Repeat", description: "Loops forever.", action: createTestAction("count", () => { visits++; }), next: "Repeat" }],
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
      { name: "Fails", description: "Throws.", action: createTestAction("throw", () => { throw new Error("action error"); }), next: "Dependent" },
      { name: "Dependent", description: "Must not execute.", action: createTestAction("record", () => { executed.push("dependent"); }) },
    ],
  };
  await assert.rejects(runWorkflow(workflow, {}), /action error/);
  assert.deepEqual(executed, []);

  const cancellation = Object.assign(new Error("Cancelled"), { name: "ExitPromptError" });
  const cancelWorkflow: Workflow<object> = {
    name: "Prompt cancellation",
    description: "Propagates Inquirer cancellation.",
    startStep: "Prompt",
    steps: [{ name: "Prompt", description: "Can be cancelled.", action: createTestAction("input", () => { throw cancellation; }) }],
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
        action: createTestAction("record", (runtime) => {
          runtime!.workflowContext.metadata.set(BEAD_ID, "factory-safe");
          runtime!.workflowContext.metadata.set(COMMIT_ID, "abc123");
          runtime!.workflowContext.metadata.set(QUALITY_REVIEW_SOURCE, "source-tree-hash");
          runtime!.workflowContext.metadata.set(FINDING_BEAD_IDS, ["factory-finding-1"]);
          runtime!.workflowContext.metadata.set("privateValue", "do-not-persist");
        }),
        next: "Skipped step",
      },
      {
        name: "Skipped step",
        description: "Does not run its action.",
        preExecutionSwitch: createTestCheck("skip", () => "Not needed."),
        action: createTestAction("no-op", () => assert.fail("skipped action ran")),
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
    steps: [{ name: "Fail", description: "Throws a token-bearing error.", action: createTestAction("throw", () => { throw new Error("provider rejected Bearer super-secret-token"); }) }],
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
    steps: [{ name: "Done", description: "Completes.", action: createTestAction("done") }],
  };
  const fails: Workflow<object> = {
    name: "Persistence outage failure",
    description: "Keeps the original workflow error.",
    startStep: "Fail",
    steps: [{ name: "Fail", description: "Throws.", action: createTestAction("throw", () => { throw new Error("original workflow failure"); }) }],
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
test("required run-history persistence fails before workflow actions run", async () => {
  const durable = await runWorkflow({
    name: "Required persistence succeeds",
    description: "Records the configured policy.",
    startStep: "Done",
    steps: [{ name: "Done", description: "Completes.", action: createTestAction("no-op") }],
  }, {}, { output: "silent", persistenceFailurePolicy: "required" });
  assert.equal(durable.persistenceFailurePolicy, "required");
  const stored = await lookupWorkflowRun(durable.id);
  assert.equal(stored.status, "found");
  if (stored.status === "found") {
    assert.equal(stored.run.persistenceFailurePolicy, "required");
    assert.match(formatWorkflowRunDetail(stored.run), /Persistence failure policy: required/);
  }

  const blocker = join(testRunsDirectory, "required-persistence-blocker");
  await writeFile(blocker, "block");
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = blocker;
  let actionRuns = 0;
  const events: string[] = [];
  const workflow: Workflow<object> = {
    name: "Required persistence failure",
    description: "Does not execute actions without durable run history.",
    startStep: "Action",
    steps: [{ name: "Action", description: "Must not run.", action: createTestAction("count", () => { actionRuns++; }) }],
  };
  try {
    await assert.rejects(runWorkflow(workflow, {}, {
      output: "silent",
      persistenceFailurePolicy: "required",
      onEvent: (event) => events.push(event.type),
    }), /Required workflow run persistence failed/);
    assert.equal(actionRuns, 0);
    assert.ok(events.includes("persistence.warning"));
    assert.ok(events.includes("workflow.failed"));
  } finally {
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(blocker, { force: true });
  }
});

test("required persistence checkpoints stop later workflow steps", async () => {
  const blocker = join(testRunsDirectory, "required-checkpoint-blocker");
  await writeFile(blocker, "block");
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  let nextStepRan = false;
  const workflow: Workflow<object> = {
    name: "Required checkpoint failure",
    description: "Stops when an in-action checkpoint cannot be written.",
    startStep: "Checkpoint",
    steps: [
      {
        name: "Checkpoint",
        description: "Forces the persistence failure after run start.",
        action: createTestAction("checkpoint", async (runtime) => {
          const currentDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
          process.env.SOFTWARE_FACTORY_RUNS_DIR = blocker;
          try {
            await checkpointWorkflowRun(runtime!.workflowContext);
          } finally {
            if (currentDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
            else process.env.SOFTWARE_FACTORY_RUNS_DIR = currentDirectory;
          }
        }),
        next: "Must not run",
      },
      {
        name: "Must not run",
        description: "Proves the failed checkpoint halts the workflow.",
        action: createTestAction("flag", () => { nextStepRan = true; }),
      },
    ],
  };
  try {
    await assert.rejects(runWorkflow(workflow, {}, { output: "silent", persistenceFailurePolicy: "required" }), /Required workflow checkpoint failed/);
    assert.equal(nextStepRan, false);
  } finally {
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
    const model = { model: { id: "reviewer-model" }, modelRuntime: {} };
    const operationContext = testContext(new Map<string, unknown>([[piModelKey(REVIEWER_MODEL), model]]));
    let called = false;
    const reviewAction = reviewClosedBeadAction(async (repositoryPath, selected, selectedModel) => {
      called = true;
      assert.equal(repositoryPath, path);
      assert.deepEqual(selected, bead);
      assert.equal(selectedModel, model);
      return [{ title: "Missing one", description: "One criterion is missing" }, { title: "Missing two", description: "Another criterion is missing" }];
    });
    await invokeAction(reviewAction, { repositoryPath: path, bead }, operationContext);
    assert.equal(called, true);
    const findings = operationContext.metadata.get(REVIEW_FINDINGS) as { title: string; description: string }[];
    assert.equal(findings.length, 2);
    await invokeAction(createFindingBeadsAction(async () => "new"), { repositoryPath: path, bead, findings }, operationContext);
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
    const firstOptions = { repositoryPath: path, bead, findings };
    const action = createFindingBeadsAction(async (finding, existing) => {
      if (finding.title === "First finding, rephrased") {
        assert.deepEqual(existing, [{ id: "factory-finding-1", title: "First finding", description: "First gap" }]);
        return existing[0]!.id;
      }
      return "new";
    });
    await assert.rejects(async () => invokeAction(action, firstOptions, firstContext), /created or recovered: factory-finding-1/);
    assert.deepEqual(firstContext.metadata.get(FINDING_BEAD_IDS), ["factory-finding-1"]);
    const savedPartial = (await recentWorkflowRuns(100)).find(({ id }) => id === firstContext.id);
    assert.deepEqual(savedPartial?.metadata.findingBeadIds, ["factory-finding-1"]);

    delete process.env.FAIL_SECOND;
    const retryContext = testContext();
    retryContext.id = "retried-finding-run";
    const retryFindings = [{ title: "First finding, rephrased", description: "The first gap, stated differently" }, findings[1]!];
    await invokeAction(action, { ...firstOptions, findings: retryFindings }, retryContext);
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
        { name: "Commit", description: "Commits changes.", action: { ...commitAction, id: "commit-and-capture", async run(input, operationContext, runtime) { context = runtime!.workflowContext; await commitAction.run(input, operationContext, runtime); return null; } }, next: "Close feature bead" },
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

    await invokeAction(closeBeadAction, { prompt: "Add recoverable feature", repositoryPath }, context!);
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
    const workflowContext = testContext();
    const options = { prompt: "Add a thing", repositoryPath: path };
    assert.equal(typeof await invokeCheck(beadsEnabledCheck, options, workflowContext), "string");
    await writeFile(marker, "enabled");
    assert.equal(await invokeCheck(beadsEnabledCheck, options, workflowContext), true);
    workflowContext.metadata.set(BEADS_ENABLED, true);
    await invokeAction(createBeadAction, options, workflowContext);
    assert.equal(workflowContext.metadata.get(BEAD_ID), "factory-abc");
    const recoveredContext = testContext();
    await invokeAction(createBeadAction, options, recoveredContext);
    assert.equal(recoveredContext.metadata.get(BEAD_ID), "factory-abc");
    await invokeAction(closeBeadAction, options, workflowContext);
    assert.equal(workflowContext.metadata.get(BEAD_CLOSED), true);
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
    assert.equal(await invokeCheck(reviewRepositoryCheck, { repositoryPath: path }, context), true);
    assert.equal(await invokeCheck(cleanRepositoryCheck, { repositoryPath: path, prompt: "Feature" }, context), true);
    await writeFile(join(path, "dirty.txt"), "dirty");
    assert.equal(await invokeCheck(reviewRepositoryCheck, { repositoryPath: path }, context), true);
    assert.match(String(await invokeCheck(cleanRepositoryCheck, { repositoryPath: path, prompt: "Feature" }, context)), /uncommitted changes/);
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
    assert.equal(await invokeCheck(sourceSnapshotCurrentCheck, { repositoryPath: path, prompt: "Feature" }, context), true);
    const { stdout: originalHead } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    await writeFile(join(path, "feature.txt"), "changed after checks\n");
    assert.match(String(await invokeCheck(sourceSnapshotCurrentCheck, { repositoryPath: path, prompt: "Feature" }, context)), /changed after review or validation/);
    await assert.rejects(async () => invokeAction(commitAction, { prompt: "Add feature", repositoryPath: path }, context), /Source changed since review or validation/);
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
    await invokeAction(commitAction, { prompt: "Add profile settings", repositoryPath: path }, context);
    const { stdout } = await execFileAsync("git", ["-C", path, "log", "-1", "--format=%s"]);
    assert.equal(stdout.trim(), "feat: add profile settings (factory-abc)");
    const { stdout: commitId } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    assert.equal(context.metadata.get(COMMIT_ID), commitId.trim());
    await invokeAction(commitAction, { prompt: "Add profile settings", repositoryPath: path }, context);
    const { stdout: headAfterRetry } = await execFileAsync("git", ["-C", path, "rev-parse", "HEAD"]);
    assert.equal(headAfterRetry.trim(), commitId.trim());
    const freshMetadata = await verifiedSourceMetadata(path);
    freshMetadata.set(BEAD_ID, "factory-abc");
    const freshContext = testContext(freshMetadata);
    await assert.rejects(async () => invokeAction(commitAction, { prompt: "No changes", repositoryPath: path }, freshContext), /no changes to commit/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
