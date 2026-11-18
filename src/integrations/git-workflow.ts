import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export type GitWorkflowOptions = { repositoryPath: string; branch?: string; baseBranch?: string; remote?: string; timeoutMs?: number };
export type BackportOptions = { repositoryPath: string; sourceCommit: string; targetBranch: string; backportBranch: string; timeoutMs?: number };
export type GitCommandRunner = (repositoryPath: string, args: string[], timeoutMs: number) => Promise<string>;

async function runGit(repositoryPath: string, args: string[], timeoutMs: number): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repositoryPath, ...args], { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true });
    return stdout.trim();
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { killed?: boolean };
    throw new Error(details.killed ? "Git operation timed out" : details.code === "ENOENT" ? "Git is not installed" : "Git operation failed; inspect repository state and Git output locally");
  }
}
function valid(options: GitWorkflowOptions): { path: string; timeout: number } {
  if (typeof options.repositoryPath !== "string" || !options.repositoryPath.trim()) throw new Error("Repository path is required");
  const timeout = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS) throw new Error(`Git timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return { path: options.repositoryPath, timeout };
}
function refName(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.startsWith("-") || value.includes("\0")) throw new Error(`${label} is required and must be a valid Git ref`);
  return value.trim();
}
export function createGitWorkflowOperations(runner: GitCommandRunner = runGit) {
  return {
    async changeBranch(options: GitWorkflowOptions) {
      const { path, timeout } = valid(options);
      const branch = refName(options.branch, "Branch");
      await runner(path, ["check-ref-format", "--branch", branch], timeout);
      await runner(path, ["switch", "--", branch], timeout);
      return { operation: "change-branch", branch };
    },
    async createBranch(options: GitWorkflowOptions) {
      const { path, timeout } = valid(options);
      const branch = refName(options.branch, "Branch");
      await runner(path, ["check-ref-format", "--branch", branch], timeout);
      await runner(path, ["switch", "-c", branch], timeout);
      return { operation: "create-branch", branch };
    },
    async prepareBackport(options: BackportOptions) {
      const { path, timeout } = valid(options);
      const sourceCommit = refName(options.sourceCommit, "Source commit");
      const targetBranch = refName(options.targetBranch, "Target branch");
      const backportBranch = refName(options.backportBranch, "Backport branch");
      await runner(path, ["check-ref-format", "--branch", targetBranch], timeout);
      await runner(path, ["check-ref-format", "--branch", backportBranch], timeout);
      const resolvedSource = await runner(path, ["rev-parse", "--verify", `${sourceCommit}^{commit}`], timeout);
      if (!/^[0-9a-f]{40,64}$/i.test(resolvedSource) || resolvedSource.toLowerCase() !== sourceCommit.toLowerCase()) throw new Error("Source commit must be an exact full commit SHA");
      const targetRef = `refs/heads/${targetBranch}`;
      await runner(path, ["show-ref", "--verify", "--quiet", targetRef], timeout);
      await runner(path, ["switch", "--create", backportBranch, targetRef], timeout);
      try {
        await runner(path, ["cherry-pick", "--no-edit", resolvedSource], timeout);
      } catch (error) {
        try {
          await runner(path, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"], timeout);
        } catch {
          throw error;
        }
        return Object.freeze({ operation: "prepare-backport", status: "conflict" as const, sourceCommit: resolvedSource, targetBranch, backportBranch });
      }
      const resultCommit = await runner(path, ["rev-parse", "HEAD"], timeout);
      return Object.freeze({ operation: "prepare-backport", status: "ready" as const, sourceCommit: resolvedSource, targetBranch, backportBranch, resultCommit });
    },
    async mergeBaseBranch(options: GitWorkflowOptions) {
      const { path, timeout } = valid(options);
      const base = refName(options.baseBranch, "Base branch");
      await runner(path, ["check-ref-format", "--branch", base], timeout);
      await runner(path, ["merge", "--no-edit", base], timeout);
      return { operation: "merge-base-branch", baseBranch: base };
    },
    async push(options: GitWorkflowOptions) {
      const { path, timeout } = valid(options);
      const remote = refName(options.remote, "Remote");
      const branch = refName(options.branch, "Branch");
      await runner(path, ["check-ref-format", "--branch", branch], timeout);
      await runner(path, ["remote", "get-url", remote], timeout);
      await runner(path, ["push", "--", remote, `HEAD:refs/heads/${branch}`], timeout);
      return { operation: "push", remote, branch };
    },
  };
}
export type GitWorkflowOperations = ReturnType<typeof createGitWorkflowOperations>;
