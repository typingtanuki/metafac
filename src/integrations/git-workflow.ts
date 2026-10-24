import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const GIT_OPERATION_RESULT = "gitOperationResult";
export type GitWorkflowOptions = { repositoryPath: string; branch?: string; baseBranch?: string; remote?: string; timeoutMs?: number };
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
function optionsFrom(action: import("../workflow/types.js").ActionOptions<GitWorkflowOptions>): GitWorkflowOptions {
  return { ...action, repositoryPath: action.repositoryPath ?? "" };
}
function makeAction<K extends keyof GitWorkflowOperations>(key: K, label: string): Action<GitWorkflowOptions> {
  return { name: label, description: `${label} using validated Git arguments and a bounded subprocess timeout.`, async execute(options) {
    const result = await createGitWorkflowOperations()[key](optionsFrom(options));
    options.context.metadata.set(GIT_OPERATION_RESULT, result);
  } };
}
export const changeGitBranchAction = makeAction("changeBranch", "Change Git branch");
export const createGitBranchAction = makeAction("createBranch", "Create Git branch");
export const mergeGitBaseBranchAction = makeAction("mergeBaseBranch", "Merge base branch");
export const pushGitBranchAction = makeAction("push", "Push branch to remote");
export const changeGitBranchStep: Step<GitWorkflowOptions> = { name: "Change Git branch", description: "Switches to the selected branch.", action: changeGitBranchAction };
export const createGitBranchStep: Step<GitWorkflowOptions> = { name: "Create Git branch", description: "Creates and switches to a branch.", action: createGitBranchAction };
export const mergeGitBaseBranchStep: Step<GitWorkflowOptions> = { name: "Merge base branch", description: "Merges the configured base branch into the current branch.", action: mergeGitBaseBranchAction };
export const pushGitBranchStep: Step<GitWorkflowOptions> = { name: "Push branch to remote", description: "Pushes the current HEAD to the configured remote branch; this step mutates remote state.", action: pushGitBranchAction };
