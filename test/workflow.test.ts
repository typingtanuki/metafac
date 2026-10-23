import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createBeadAction } from "../src/workflow/actions/create-bead.js";
import { closeBeadAction } from "../src/workflow/actions/close-bead.js";
import { commitAction, conventionalCommitMessage } from "../src/workflow/actions/commit.js";
import { implementationPrompt } from "../src/workflow/actions/develop-feature.js";
import { beadsEnabledCheck } from "../src/workflow/checks/beads-enabled.js";
import { cleanRepositoryCheck } from "../src/workflow/checks/clean-repository.js";
import { reviewApprovedCheck } from "../src/workflow/checks/review-approved.js";
import { reviewRetryLimitCheck } from "../src/workflow/checks/review-retry-limit.js";
import { BEAD_ID, BEADS_ENABLED, REVIEW_APPROVED, REVIEW_FEEDBACK, REVIEW_RETRIES } from "../src/workflow/metadata.js";
import { featureWorkflow } from "../src/workflow/feature-workflow.js";
import { formatWorkflowGraph, workflowChoices } from "../src/workflow/presentation.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow } from "../src/workflow/types.js";

const execFileAsync = promisify(execFile);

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

const reviewMetadata = () => new Map<string, unknown>([
  [REVIEW_APPROVED, false],
  [REVIEW_FEEDBACK, []],
  [REVIEW_RETRIES, 0],
]);

test("developer and reviewer are separate graph steps; feedback loops back before commit", async () => {
  const prompts: string[] = [];
  let reviews = 0;
  let commits = 0;
  const workflow: Workflow<{ prompt: string }> = {
    name: "Review cycle",
    description: "Branches between separate development and review steps.",
    startStep: "Develop",
    initialMetadata: reviewMetadata(),
    steps: [
      {
        name: "Develop",
        description: "Implements the request and recorded reviewer feedback.",
        action: { name: "Develop action", description: "Records each implementation prompt.", execute: ({ prompt, metadata }) => { prompts.push(implementationPrompt(prompt!, Array.isArray(metadata.get(REVIEW_FEEDBACK)) ? metadata.get(REVIEW_FEEDBACK) as string[] : [])); } },
        next: "Review",
      },
      {
        name: "Review",
        description: "Reviews the implementation and writes the routing metadata.",
        action: { name: "Review action", description: "Requests changes once, then approves.", execute: ({ metadata }) => {
          reviews++;
          if (reviews === 1) {
            metadata.set(REVIEW_APPROVED, false);
            metadata.set(REVIEW_FEEDBACK, ["Fix the null case"]);
            metadata.set(REVIEW_RETRIES, 1);
          } else {
            metadata.set(REVIEW_APPROVED, true);
          }
        } },
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Commit", onFailure: "Develop" },
      },
      { name: "Commit", description: "Runs after review approval.", action: { name: "Commit action", description: "Records commit.", execute: () => { commits++; } } },
    ],
  };

  await runWorkflow(workflow, { prompt: "Add feature" });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], "Add feature");
  assert.ok(prompts[1].includes("Fix the null case"));
  assert.equal(reviews, 2);
  assert.equal(commits, 1);
});

test("review retry limit fails after five graph retries", async () => {
  let developments = 0;
  let reviews = 0;
  const workflow: Workflow<object> = {
    name: "Bounded review cycle",
    description: "Repeated review failures stop at the retry gate.",
    startStep: "Develop",
    initialMetadata: reviewMetadata(),
    steps: [
      { name: "Develop", description: "Implementation attempt.", action: { name: "Develop", description: "Counts attempts.", execute: () => { developments++; } }, next: "Review" },
      {
        name: "Review",
        description: "Always requests changes.",
        action: { name: "Review", description: "Records feedback.", execute: ({ metadata }) => {
          reviews++;
          metadata.set(REVIEW_APPROVED, false);
          metadata.set(REVIEW_FEEDBACK, [`Still broken ${reviews}`]);
          metadata.set(REVIEW_RETRIES, reviews);
        } },
        postExecutionGate: reviewRetryLimitCheck,
        next: { check: reviewApprovedCheck, onPass: "Commit", onFailure: "Develop" },
      },
      { name: "Commit", description: "Must not run.", action: { name: "Commit", description: "Counts commits.", execute: () => assert.fail("must not commit") } },
    ],
  };
  await assert.rejects(runWorkflow(workflow, {}), /Review did not approve.*after 5 retries/);
  assert.equal(developments, 6);
  assert.equal(reviews, 6);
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

test("feature workflow keeps developer and reviewer as distinct graph steps", () => {
  assert.ok(featureWorkflow.name && featureWorkflow.description);
  assert.deepEqual(featureWorkflow.steps.map(({ name }) => name), [
    "Enter feature request", "Enter repository path", "Detect Beads", "Check clean repository",
    "Create feature bead", "Develop feature", "Review feature", "Commit feature", "Close feature bead",
  ]);
  assert.ok(featureWorkflow.steps.every((step) => step.name && step.description));
  const develop = featureWorkflow.steps.find((step) => step.name === "Develop feature")!;
  const review = featureWorkflow.steps.find((step) => step.name === "Review feature")!;
  assert.ok(develop.action);
  assert.equal(develop.next, "Review feature");
  assert.ok(review.action && review.postExecutionGate);
  assert.deepEqual(review.next && typeof review.next !== "string" ? [review.next.onPass, review.next.onFailure] : [], ["Commit feature", "Develop feature"]);
});

test("workflow chooser and preview display descriptions and graph routes", () => {
  const [choice] = workflowChoices([featureWorkflow]);
  assert.match(choice.name, /\u001b\[1mImplement feature\u001b\[22m/);
  assert.equal(choice.description, featureWorkflow.description);
  const graph = formatWorkflowGraph(featureWorkflow);
  assert.ok(graph.includes("Enter feature request"));
  assert.ok(graph.includes("Collects the requested feature"));
  assert.ok(graph.includes("Next: Enter repository path"));
  assert.ok(graph.includes("If Reviewer approved implementation passes: Commit feature; otherwise: Develop feature"));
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

test("Beads checks and actions use repository-scoped commands and metadata", async () => {
  const path = await mkdtemp(join(tmpdir(), "fake-bd-"));
  const bin = join(path, "bin");
  const marker = join(path, "enabled");
  const log = join(path, "commands");
  await mkdir(bin);
  await writeFile(join(bin, "bd"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$COMMAND_LOG"\ncase "$*" in\n  *where*) if [ -f "$BEADS_MARKER" ]; then exit 0; else echo 'no beads project found' >&2; exit 1; fi ;;\n  *create*) echo factory-abc ;;\nesac\n`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.BEADS_MARKER = marker;
  process.env.COMMAND_LOG = log;
  try {
    const options = { prompt: "Add a thing", repositoryPath: path, metadata: new Map<string, unknown>() };
    assert.equal(typeof await beadsEnabledCheck.check(options), "string");
    await writeFile(marker, "enabled");
    assert.equal(await beadsEnabledCheck.check(options), true);
    options.metadata.set(BEADS_ENABLED, true);
    await createBeadAction.execute(options);
    assert.equal(options.metadata.get(BEAD_ID), "factory-abc");
    await closeBeadAction.execute(options);
    const commands = await readFile(log, "utf8");
    assert.match(commands, /-C .* create --title Add a thing --description Add a thing --type feature --silent/);
    assert.match(commands, /-C .* close factory-abc --reason Implemented and committed by software factory/);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.BEADS_MARKER;
    delete process.env.COMMAND_LOG;
    await rm(path, { recursive: true, force: true });
  }
});

test("clean repository check returns a pure pass or failure result", async () => {
  const path = await makeRepository();
  const metadata = new Map<string, unknown>();
  try {
    assert.equal(await cleanRepositoryCheck.check({ repositoryPath: path, prompt: "Feature", metadata }), true);
    await writeFile(join(path, "dirty.txt"), "dirty");
    assert.match(String(await cleanRepositoryCheck.check({ repositoryPath: path, prompt: "Feature", metadata })), /uncommitted changes/);
    assert.equal(metadata.size, 0);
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
    const metadata = new Map([[BEAD_ID, "factory-abc"]]);
    await commitAction.execute({ prompt: "Add profile settings", repositoryPath: path, metadata });
    const { stdout } = await execFileAsync("git", ["-C", path, "log", "-1", "--format=%s"]);
    assert.equal(stdout.trim(), "feat: add profile settings (factory-abc)");
    await assert.rejects(async () => commitAction.execute({ prompt: "No changes", repositoryPath: path, metadata }), /no changes to commit/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
