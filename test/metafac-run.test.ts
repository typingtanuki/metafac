import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runConfiguredWorkflow } from "../src/cli/run.js";
import { METAFAC_CONFIG_FILE } from "../src/cli/config.js";
import { promptForRepositoryAction } from "../src/workflow/actions/prompt-for-repository.js";
import { promptForReviewRepositoryAction } from "../src/workflow/actions/prompt-for-review-repository.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";

const execFileAsync = promisify(execFile);
async function gitProject() {
  const root = await mkdtemp(join(tmpdir(), "metafac-run-"));
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  return root;
}
function context(): WorkflowContext {
  return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("run loads the selected workflow and supplies the repository root", async () => {
  const root = await gitProject();
  const nested = join(root, "nested");
  await mkdir(nested);
  const workflow: Workflow<{ repositoryPath: string }> = {
    name: "Configured workflow", description: "Test saved workflow dispatch.", startStep: "Record path",
    steps: [{ name: "Record path", description: "Save injected repository path.", action: { name: "Record", description: "Record.", execute: ({ repositoryPath, context: ctx }) => { ctx.metadata.set("observedPath", repositoryPath); } } }],
  };
  try {
    await writeFile(join(root, METAFAC_CONFIG_FILE), JSON.stringify({ version: 1, workflow: workflow.name }));
    const result = await runConfiguredWorkflow({ cwd: nested, workflows: [workflow] });
    assert.equal(result.status, "succeeded");
    assert.equal(await realpath(result.metadata.get("observedPath") as string), await realpath(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("run reports missing, malformed, and unknown workflow configuration", async () => {
  const root = await gitProject();
  const workflow: Workflow<object> = { name: "Known", description: "Test workflow.", startStep: "Done", steps: [{ name: "Done", description: "No-op.", action: { name: "No-op", description: "No-op.", execute() {} } }] };
  try {
    await assert.rejects(runConfiguredWorkflow({ cwd: root, workflows: [workflow] }), /metafac init.*no longer creates workflow configuration/);
    const configPath = join(root, METAFAC_CONFIG_FILE);
    await writeFile(configPath, "{");
    await assert.rejects(runConfiguredWorkflow({ cwd: root, workflows: [workflow] }), /invalid JSON/);
    await writeFile(configPath, JSON.stringify({ version: 2, workflow: workflow.name }));
    await assert.rejects(runConfiguredWorkflow({ cwd: root, workflows: [workflow] }), /version 1/);
    await writeFile(configPath, JSON.stringify({ version: 1, workflow: "missing" }));
    await assert.rejects(runConfiguredWorkflow({ cwd: root, workflows: [workflow] }), /registered/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("run mode preserves the repository supplied to feature and review workflows", async () => {
  const expected = "/configured/repository";
  const ctx = context();
  const featureOptions = { repositoryPath: expected, context: ctx };
  await promptForRepositoryAction.execute(featureOptions);
  assert.equal(featureOptions.repositoryPath, expected);
  const reviewOptions = { repositoryPath: expected, context: ctx };
  await promptForReviewRepositoryAction.execute(reviewOptions);
  assert.equal(reviewOptions.repositoryPath, expected);
});
