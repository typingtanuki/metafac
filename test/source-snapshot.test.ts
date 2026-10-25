import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";

const execFileAsync = promisify(execFile);

async function repository(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "factory-source-snapshot-"));
  await execFileAsync("git", ["init", "-q"], { cwd: path });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd: path });
  await execFileAsync("git", ["config", "user.email", "factory@example.test"], { cwd: path });
  await writeFile(join(path, ".gitignore"), "ignored.txt\n");
  await writeFile(join(path, "tracked.txt"), "baseline\n");
  await execFileAsync("git", ["add", "-A"], { cwd: path });
  await execFileAsync("git", ["commit", "-qm", "chore: initialize"], { cwd: path });
  return path;
}

test("source fingerprint is stable, includes commit and stageable working-tree content, and leaves the index untouched", async () => {
  const path = await repository();
  try {
    const beforeStatus = (await execFileAsync("git", ["status", "--porcelain"], { cwd: path })).stdout;
    const first = await workingTreeFingerprint(path);
    assert.equal(await workingTreeFingerprint(path), first);
    await writeFile(join(path, "new-file.txt"), "untracked but stageable\n");
    assert.notEqual(await workingTreeFingerprint(path), first);
    await writeFile(join(path, "ignored.txt"), "not included by git add -A\n");
    const withIgnoredFile = await workingTreeFingerprint(path);
    assert.notEqual(withIgnoredFile, first);
    await rm(join(path, "new-file.txt"));
    assert.equal(await workingTreeFingerprint(path), first);
    assert.equal((await execFileAsync("git", ["status", "--porcelain"], { cwd: path })).stdout, beforeStatus);
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("source fingerprint rejects paths without a committed Git checkout", async () => {
  const path = await mkdtemp(join(tmpdir(), "factory-source-snapshot-empty-"));
  try { await assert.rejects(workingTreeFingerprint(path), /Could not fingerprint/); }
  finally { await rm(path, { recursive: true, force: true }); }
});
