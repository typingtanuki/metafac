import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { workingTreeFingerprint } from "./source-snapshot.js";

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT = 1024 * 1024;

async function git(repositoryPath: string, args: string[]) {
  return execFileAsync("git", ["-C", repositoryPath, ...args], { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
}

export async function checkGitRepository(repositoryPath: string, requireClean: boolean): Promise<true | string> {
  if (!repositoryPath?.trim()) return "Repository path was not provided.";
  try {
    await git(repositoryPath, ["rev-parse", "--show-toplevel"]);
    if (requireClean) {
      const { stdout } = await git(repositoryPath, ["status", "--porcelain"]);
      if (stdout.trim()) return `Repository has uncommitted changes: ${repositoryPath}`;
    }
    return true;
  } catch (error) {
    return `Could not verify Git repository ${repositoryPath}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export type ReviewedCommitOptions = { repositoryPath: string; message: string; expectedSource?: string; previousCommitId?: string };
export type ReviewedCommitResult = { commitId: string; alreadyCommitted: boolean };

export async function commitReviewedChanges(options: ReviewedCommitOptions): Promise<ReviewedCommitResult> {
  const { repositoryPath, expectedSource, previousCommitId } = options;
  if (previousCommitId) {
    await git(repositoryPath, ["cat-file", "-e", `${previousCommitId}^{commit}`]);
    const { stdout: remainingChanges } = await git(repositoryPath, ["status", "--porcelain"]);
    if (remainingChanges.trim()) throw new Error(`Run already recorded commit ${previousCommitId}, but repository changes remain; inspect them before recovering`);
    return { commitId: previousCommitId, alreadyCommitted: true };
  }
  if (!expectedSource || await workingTreeFingerprint(repositoryPath) !== expectedSource) {
    throw new Error("Source changed since review or validation; repeat both reviews and project checks before committing");
  }
  await git(repositoryPath, ["add", "-A"]);
  const { stdout: stagedTree } = await git(repositoryPath, ["write-tree"]);
  if (stagedTree.trim() !== expectedSource.slice(expectedSource.lastIndexOf(":") + 1)) {
    throw new Error("Staged source no longer matches the reviewed and validated snapshot; no commit was created");
  }
  const { stdout: status } = await git(repositoryPath, ["status", "--porcelain"]);
  if (!status.trim()) throw new Error("Implementation produced no changes to commit");
  await git(repositoryPath, ["commit", "-m", options.message]);
  const { stdout: commitId } = await git(repositoryPath, ["rev-parse", "HEAD"]);
  return { commitId: commitId.trim(), alreadyCommitted: false };
}
