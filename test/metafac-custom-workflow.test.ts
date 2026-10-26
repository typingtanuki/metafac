import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadRepositoryWorkflow } from "../src/cli/custom-workflow.js";
import { runWorkflow } from "../src/workflow/runner.js";

const execFileAsync = promisify(execFile);
async function gitProject() {
  const root = await mkdtemp(join(tmpdir(), "metafac-custom-"));
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  return root;
}

const minimalWorkflow = `export const workflow = {
  name: "Custom test workflow",
  description: "Records the repository path.",
  startStep: "Record repository",
  steps: [{
    name: "Record repository",
    description: "Record the repository path.",
    action: { name: "Record", description: "Record.", execute: ({ repositoryPath, context }) => { context.metadata.set("repositoryPath", repositoryPath); } }
  }]
};\n`;

test("custom TypeScript workflows can be loaded, validated, and run with repository context", async () => {
  const root = await gitProject();
  const nested = join(root, "nested");
  await mkdir(nested);
  await writeFile(join(root, "workflow.ts"), minimalWorkflow);
  try {
    const loaded = await loadRepositoryWorkflow("workflow.ts", nested);
    assert.equal(loaded.repositoryPath, root);
    const result = await runWorkflow(loaded.workflow, { repositoryPath: loaded.repositoryPath });
    assert.equal(result.status, "succeeded");
    assert.equal(result.metadata.get("repositoryPath"), root);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("custom workflow loading rejects invalid exports, graphs, paths, and symlinks", async () => {
  const root = await gitProject();
  const outside = await mkdtemp(join(tmpdir(), "metafac-outside-"));
  await writeFile(join(root, "missing-export.ts"), "export const other = {};\n");
  await writeFile(join(root, "invalid-graph.ts"), `export const workflow = { name: "Invalid", description: "Invalid graph", startStep: "missing", steps: [{ name: "Present", description: "Present", action: { name: "No-op", description: "No-op", execute() {} } }] };\n`);
  await writeFile(join(outside, "outside.ts"), minimalWorkflow);
  try {
    await assert.rejects(loadRepositoryWorkflow("missing-export.ts", root), /must export a named "workflow" object/);
    await assert.rejects(loadRepositoryWorkflow("invalid-graph.ts", root), /Unknown workflow start step/);
    await assert.rejects(loadRepositoryWorkflow("../outside/outside.ts", root), /inside the current Git repository/);
    await assert.rejects(loadRepositoryWorkflow("missing.ts", root), /file not found/);
    await assert.rejects(loadRepositoryWorkflow("workflow.js", root), /\.ts extension/);
    try {
      await symlink(join(outside, "outside.ts"), join(root, "linked-workflow.ts"));
      await assert.rejects(loadRepositoryWorkflow("linked-workflow.ts", root), /symlinks must resolve inside/);
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
