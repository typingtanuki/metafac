import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commitReviewedChanges } from "../src/integrations/git-repository.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";

const execFileAsync = promisify(execFile);

async function repository(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "factory-git-repository-"));
  await execFileAsync("git", ["init", "-q"], { cwd: path });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd: path });
  await execFileAsync("git", ["config", "user.email", "factory@example.test"], { cwd: path });
  await writeFile(join(path, "tracked.txt"), "baseline\n");
  await execFileAsync("git", ["add", "-A"], { cwd: path });
  await execFileAsync("git", ["commit", "-qm", "chore: initialize"], { cwd: path });
  return path;
}

async function git(path: string, ...args: string[]): Promise<string> {
  return (await execFileAsync("git", args, { cwd: path })).stdout.trim();
}

test("scoped reviewed commit leaves unrelated working-tree changes uncommitted", async () => {
  const path = await repository();
  try {
    await writeFile(join(path, "feature file.txt"), "reviewed\n");
    await writeFile(join(path, "unrelated.txt"), "keep out of this commit\n");
    const expectedSource = await workingTreeFingerprint(path);
    const result = await commitReviewedChanges({
      repositoryPath: path,
      message: "feat: add scoped file",
      expectedSource,
      paths: ["feature file.txt"],
    });

    assert.equal(result.alreadyCommitted, false);
    assert.equal(await git(path, "show", "--pretty=format:", "--name-only", "HEAD"), "feature file.txt");
    assert.match(await git(path, "status", "--porcelain"), /\?\? unrelated\.txt/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("scoped reviewed commit refuses unrelated pre-staged changes", async () => {
  const path = await repository();
  try {
    const originalHead = await git(path, "rev-parse", "HEAD");
    await writeFile(join(path, "selected.txt"), "selected\n");
    await writeFile(join(path, "unrelated.txt"), "already staged\n");
    await execFileAsync("git", ["add", "unrelated.txt"], { cwd: path });
    const expectedSource = await workingTreeFingerprint(path);

    await assert.rejects(
      commitReviewedChanges({ repositoryPath: path, message: "feat: scoped", expectedSource, paths: ["selected.txt"] }),
      /Staged changes exceed requested commit paths: unrelated\.txt/,
    );
    assert.equal(await git(path, "rev-parse", "HEAD"), originalHead);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("reviewed commit without paths retains all-change behavior", async () => {
  const path = await repository();
  try {
    await writeFile(join(path, "changed.txt"), "change\n");
    const expectedSource = await workingTreeFingerprint(path);
    await commitReviewedChanges({ repositoryPath: path, message: "feat: all changes", expectedSource });
    assert.equal(await git(path, "show", "--pretty=format:", "--name-only", "HEAD"), "changed.txt");
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("reviewed commit retry recovers a checkpointed commit only while the tree stays clean", async () => {
  const path = await repository();
  try {
    await writeFile(join(path, "change.txt"), "reviewed\n");
    const expectedSource = await workingTreeFingerprint(path);
    const committed = await commitReviewedChanges({
      repositoryPath: path,
      message: "feat: reviewed change",
      expectedSource,
    });

    const recovered = await commitReviewedChanges({
      repositoryPath: path,
      message: "feat: reviewed change",
      previousCommitId: committed.commitId,
    });
    assert.equal(recovered.alreadyCommitted, true);
    assert.equal(recovered.commitId, committed.commitId);

    await writeFile(join(path, "later.txt"), "not part of the recovered commit\n");
    await assert.rejects(
      commitReviewedChanges({
        repositoryPath: path,
        message: "feat: reviewed change",
        previousCommitId: committed.commitId,
      }),
      /repository changes remain/,
    );
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
