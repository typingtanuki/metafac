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
import { runReviewLoop } from "../src/workflow/actions/review-loop.js";
import { beadsEnabledCheck } from "../src/workflow/checks/beads-enabled.js";
import { cleanRepositoryCheck } from "../src/workflow/checks/clean-repository.js";
import { BEAD_ID, BEADS_ENABLED } from "../src/workflow/metadata.js";
import { featureWorkflow } from "../src/workflow/feature-workflow.js";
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

test("review feedback retries implementation and preserves feedback history", async () => {
  const prompts: string[] = [];
  const reviewContext: string[][] = [];
  const feedback = ["Fix the null case", "Add a regression test", "OK"];
  await runReviewLoop(
    "Add feature",
    async (prompt) => { prompts.push(prompt); },
    async (priorFeedback) => { reviewContext.push([...priorFeedback]); return feedback.shift()!; },
  );
  assert.equal(prompts[0], "Add feature");
  assert.ok(prompts[1].includes("Add feature") && prompts[1].includes("Fix the null case"));
  assert.ok(prompts[2].indexOf("Fix the null case") < prompts[2].indexOf("Add a regression test"));
  assert.deepEqual(reviewContext, [[], ["Fix the null case"], ["Fix the null case", "Add a regression test"]]);
});

test("review loop stops after five implementation retries", async () => {
  let implementations = 0;
  let reviews = 0;
  await assert.rejects(
    runReviewLoop("Add feature", async () => { implementations++; }, async () => { reviews++; return "CHANGES_REQUIRED: Still broken"; }),
    /Review failed after 5 retries: CHANGES_REQUIRED: Still broken/,
  );
  assert.equal(implementations, 6);
  assert.equal(reviews, 6);
});

test("switch failure skips action but satisfies dependent steps", async () => {
  const executed: string[] = [];
  const workflow: Workflow<object> = {
    name: "Test workflow",
    description: "Tests skipped-step dependency behavior.",
    steps: [
      {
        name: "Optional step",
        description: "Runs only when enabled.",
        preExecutionSwitch: { name: "Disabled", description: "Skip this step.", check: () => "Feature disabled." },
        action: { name: "Must skip", description: "Should not execute.", execute: () => { executed.push("skip"); } },
      },
      {
        name: "Next step",
        description: "Continues after the optional step is skipped.",
        dependsOn: ["Optional step"],
        action: { name: "Continue", description: "Records execution.", execute: () => { executed.push("next"); } },
      },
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
    steps: [{
      name: "Gated",
      description: "Requires precondition.",
      preExecutionGate: { name: "Precondition", description: "Must pass.", check: () => "precondition missing" },
      action: { name: "Action", description: "Would execute.", execute: () => { events.push("action"); } },
    }],
  };
  await assert.rejects(runWorkflow(preGate, {}), /Precondition.*precondition missing/);
  assert.equal(events.length, 0);

  const postGate: Workflow<object> = {
    name: "Post-gate test",
    description: "A failed post-gate reports after action.",
    steps: [{
      name: "Checked",
      description: "Validates its result.",
      action: { name: "Action", description: "Runs first.", execute: () => { events.push("action"); } },
      postExecutionGate: { name: "Postcondition", description: "Must pass after action.", check: () => { events.push("check"); return "postcondition missing"; } },
    }],
  };
  await assert.rejects(runWorkflow(postGate, {}), /Postcondition.*postcondition missing/);
  assert.deepEqual(events, ["action", "check"]);
});

test("workflow metadata is shared and initialized per run", async () => {
  const originalMetadata = new Map([[BEADS_ENABLED, false]]);
  const seen: unknown[] = [];
  const workflow: Workflow<object> = {
    name: "Metadata test",
    description: "Shares metadata between dependent actions.",
    initialMetadata: originalMetadata,
    steps: [
      { name: "Record", description: "Stores Beads status.", action: { name: "Record", description: "Set value.", execute: ({ metadata }) => { metadata.set(BEADS_ENABLED, true); metadata.set(BEAD_ID, "factory-abc"); } } },
      { name: "Read", description: "Reads metadata.", dependsOn: ["Record"], action: { name: "Read", description: "Capture ID.", execute: ({ metadata }) => { seen.push(metadata.get(BEAD_ID)); } } },
    ],
  };
  await runWorkflow(workflow, {});
  assert.deepEqual(seen, ["factory-abc"]);
  assert.equal(originalMetadata.get(BEADS_ENABLED), false);
});

test("feature workflow composes the requested checks, switches, and actions", () => {
  assert.ok(featureWorkflow.name && featureWorkflow.description);
  assert.deepEqual(featureWorkflow.steps.map(({ name }) => name), [
    "Detect Beads", "Check clean repository", "Create feature bead", "Develop feature", "Commit feature", "Close feature bead",
  ]);
  assert.ok(featureWorkflow.steps.every((step) => step.name && step.description));
  assert.ok(featureWorkflow.steps[0].preExecutionSwitch && featureWorkflow.steps[0].action);
  assert.ok(featureWorkflow.steps[1].preExecutionGate);
  assert.ok(featureWorkflow.steps[2].preExecutionSwitch && featureWorkflow.steps[2].action);
  assert.ok(featureWorkflow.steps[3].action);
  assert.ok(featureWorkflow.steps[4].action);
  assert.ok(featureWorkflow.steps[5].preExecutionSwitch && featureWorkflow.steps[5].action);
});

test("workflow rejects a step without any stage", async () => {
  const invalid = {
    name: "Invalid",
    description: "A step must have a stage.",
    steps: [{ name: "Empty", description: "No stages configured." }],
  } as unknown as Workflow<object>;
  await assert.rejects(runWorkflow(invalid, {}), /must define at least one/);
});

test("action failure stops the workflow and dependent steps", async () => {
  const executed: string[] = [];
  const workflow: Workflow<object> = {
    name: "Action failure",
    description: "An action error fails the workflow.",
    steps: [
      { name: "Fails", description: "Throws.", action: { name: "Throw", description: "Failure.", execute: () => { throw new Error("action error"); } } },
      { name: "Dependent", description: "Must not execute.", dependsOn: ["Fails"], action: { name: "Record", description: "Would run.", execute: () => { executed.push("dependent"); } } },
    ],
  };
  await assert.rejects(runWorkflow(workflow, {}), /action error/);
  assert.deepEqual(executed, []);
});

test("workflow validates DAG dependencies and cycles", async () => {
  const missing: Workflow<object> = {
    name: "Missing dependency",
    description: "A dependency must name a step.",
    steps: [{ name: "Step", description: "Invalid edge.", dependsOn: ["Unknown"], action: { name: "Action", description: "No-op.", execute: () => {} } }],
  };
  await assert.rejects(runWorkflow(missing, {}), /unknown step/);
  const cyclic: Workflow<object> = {
    name: "Cycle",
    description: "Cycles cannot run.",
    steps: [
      { name: "A", description: "A.", dependsOn: ["B"], action: { name: "A", description: "No-op.", execute: () => {} } },
      { name: "B", description: "B.", dependsOn: ["A"], action: { name: "B", description: "No-op.", execute: () => {} } },
    ],
  };
  await assert.rejects(runWorkflow(cyclic, {}), /contains a cycle/);
});

test("Beads switch and actions use repository-scoped bd commands and metadata", async () => {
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
