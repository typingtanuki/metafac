import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGitWorkflowOperations } from "../src/integrations/git-workflow.js";

const exec = promisify(execFile);
async function git(path: string, ...args: string[]) { await exec("git", ["-C", path, ...args]); }
async function repo() {
  const path = await mkdtemp(join(tmpdir(), "factory-git-"));
  await git(path, "init", "-q", "-b", "main");
  await git(path, "config", "user.name", "Test"); await git(path, "config", "user.email", "test@example.test");
  await writeFile(join(path, "base.txt"), "base\n"); await git(path, "add", "base.txt"); await git(path, "commit", "-qm", "base");
  return path;
}

test("Git workflow operations create, switch, merge, and push without shell interpolation", async () => {
  const path = await repo(); const bare = await mkdtemp(join(tmpdir(), "factory-bare-"));
  try {
    await git(bare, "init", "--bare", "-q");
    await git(path, "remote", "add", "origin", bare);
    const operations = createGitWorkflowOperations();
    await operations.createBranch({ repositoryPath: path, branch: "feature/test" });
    assert.match((await exec("git", ["-C", path, "branch", "--show-current"])).stdout.trim(), /feature\/test/);
    await operations.changeBranch({ repositoryPath: path, branch: "main" });
    await writeFile(join(path, "change.txt"), "merge me\n"); await git(path, "add", "change.txt"); await git(path, "commit", "-qm", "base update");
    await operations.changeBranch({ repositoryPath: path, branch: "feature/test" });
    await operations.mergeBaseBranch({ repositoryPath: path, baseBranch: "main" });
    await operations.push({ repositoryPath: path, remote: "origin", branch: "feature/test" });
    assert.equal((await exec("git", ["--git-dir", bare, "rev-parse", "refs/heads/feature/test"])).stdout.trim(), (await exec("git", ["-C", path, "rev-parse", "HEAD"])).stdout.trim());
  } finally { await rm(path, { recursive: true, force: true }); await rm(bare, { recursive: true, force: true }); }
});

test("Git operations reject unsafe refs and invalid timeout values before invoking Git", async () => {
  let calls = 0;
  const operations = createGitWorkflowOperations(async () => { calls++; return ""; });
  await assert.rejects(operations.createBranch({ repositoryPath: "/repo", branch: "-danger" }), /valid Git ref/);
  await assert.rejects(operations.push({ repositoryPath: "/repo", remote: "origin", branch: "main", timeoutMs: 10 }), /timeout/);
  assert.equal(calls, 0);
});
