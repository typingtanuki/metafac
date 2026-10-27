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

export type ReviewedCommitOptions = {
  repositoryPath: string;
  message: string;
  expectedSource?: string;
  previousCommitId?: string;
  paths?: readonly string[];
};
export type ReviewedCommitResult = { commitId: string; alreadyCommitted: boolean };

function commitPathScopes(paths: readonly string[]): string[] {
  if (paths.length === 0) throw new Error("Commit paths must contain at least one repository-relative path");
  const normalized = paths.map((path) => {
    if (!path || path.includes("\0")) throw new Error("Commit paths must be non-empty repository-relative paths");
    const slashPath = path.replaceAll("\\", "/");
    if (slashPath.startsWith("/") || /^[A-Za-z]:\//.test(slashPath)) {
      throw new Error(`Commit path must be repository-relative: ${path}`);
    }
    const segments = slashPath.split("/");
    if (segments.includes("..")) throw new Error(`Commit path cannot escape the repository: ${path}`);
    const value = segments.filter((segment) => segment && segment !== ".").join("/") || ".";
    return value;
  });
  if (new Set(normalized).size !== normalized.length) throw new Error("Commit paths must not contain duplicates");
  return normalized;
}

function isWithinCommitScope(filePath: string, scopes: readonly string[]): boolean {
  return scopes.some((scope) => scope === "." || filePath === scope || filePath.startsWith(`${scope}/`));
}

export async function commitReviewedChanges(options: ReviewedCommitOptions): Promise<ReviewedCommitResult> {
  const { repositoryPath, expectedSource, previousCommitId } = options;
  if (previousCommitId) {
    await git(repositoryPath, ["cat-file", "-e", `${previousCommitId}^{commit}`]);
    const { stdout: remainingChanges } = await git(repositoryPath, ["status", "--porcelain"]);
    if (remainingChanges.trim()) throw new Error(`Run already recorded commit ${previousCommitId}, but repository changes remain; inspect them before recovering`);
    return { commitId: previousCommitId, alreadyCommitted: true };
  }
  const scopes = options.paths === undefined ? undefined : commitPathScopes(options.paths);
  if (!expectedSource || await workingTreeFingerprint(repositoryPath) !== expectedSource) {
    throw new Error("Source changed since review or validation; repeat both reviews and project checks before committing");
  }
  if (scopes) {
    await git(repositoryPath, ["add", "-A", "--", ...scopes.map((path) => `:(literal)${path}`)]);
    const { stdout: stagedPaths } = await git(repositoryPath, ["diff", "--cached", "--name-only", "--no-renames", "-z"]);
    const outOfScope = stagedPaths.split("\0").filter((path) => path && !isWithinCommitScope(path, scopes));
    if (outOfScope.length > 0) {
      throw new Error(`Staged changes exceed requested commit paths: ${outOfScope.join(", ")}`);
    }
    if (await workingTreeFingerprint(repositoryPath) !== expectedSource) {
      throw new Error("Source changed while staging; repeat both reviews and project checks before committing");
    }
  } else {
    await git(repositoryPath, ["add", "-A"]);
    const { stdout: stagedTree } = await git(repositoryPath, ["write-tree"]);
    if (stagedTree.trim() !== expectedSource.slice(expectedSource.lastIndexOf(":") + 1)) {
      throw new Error("Staged source no longer matches the reviewed and validated snapshot; no commit was created");
    }
  }
  const { stdout: status } = await git(repositoryPath, ["status", "--porcelain"]);
  if (!status.trim()) throw new Error("Implementation produced no changes to commit");
  await git(repositoryPath, ["commit", "-m", options.message]);
  const { stdout: commitId } = await git(repositoryPath, ["rev-parse", "HEAD"]);
  return { commitId: commitId.trim(), alreadyCommitted: false };
}
