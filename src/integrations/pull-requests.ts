import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Check, Step } from "../workflow/types.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const PULL_REQUEST_RESULT = "pullRequestResult";
export const PULL_REQUEST_CHECK_STATUS = "pullRequestCheckStatus";
export type PullRequestProvider = "github";
export type PullRequest = { id: string; title: string; state: string; url: string; headSha?: string; baseRepository?: string };
export type PullRequestCheckState = "success" | "failure" | "pending";
export type PullRequestCheckStatus = { state: PullRequestCheckState; checkedSha: string; currentHeadSha: string; checks: { name: string; state: PullRequestCheckState }[]; reason?: string };
export type PullRequestOptions = {
  repositoryPath: string;
  provider?: PullRequestProvider;
  title?: string;
  body?: string;
  base?: string;
  head?: string;
  pullRequestId?: string;
  mergeMethod?: "merge" | "squash" | "rebase";
  timeoutMs?: number;
};
export type PullRequestClient = {
  create(options: PullRequestOptions): Promise<PullRequest>;
  read(options: PullRequestOptions): Promise<PullRequest>;
  checks(options: PullRequestOptions): Promise<PullRequestCheckStatus>;
  merge(options: PullRequestOptions): Promise<PullRequest>;
};
export type PullRequestRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string> };
type RepoConfig = { pullRequest?: { provider?: PullRequestProvider } };

const required = (value: unknown, label: string) => {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`${label} is required`);
  return value.trim();
};
function timeout(options: PullRequestOptions): number {
  const value = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(value) || value < 1000 || value > MAX_TIMEOUT_MS) throw new Error(`Pull request timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return value;
}
async function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true });
    return stdout.trim();
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { killed?: boolean };
    const reason = details.killed ? "timed out" : details.code === "ENOENT" ? `${file} is not installed` : "failed";
    throw new Error(`${file} ${reason}`);
  }
}
async function resolveProvider(options: PullRequestOptions): Promise<PullRequestProvider> {
  if (options.provider) return options.provider;
  try {
    const config = JSON.parse(await readFile(resolve(options.repositoryPath, ".software-factory.json"), "utf8")) as RepoConfig;
    if (config.pullRequest?.provider === "github") return "github";
    if (config.pullRequest?.provider) throw new Error("Unknown pull request provider in .software-factory.json");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return "github";
}
function parsePullRequest(json: string): PullRequest {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("GitHub returned invalid pull request data");
  const pr = value as Record<string, unknown>;
  if ((typeof pr.number !== "number" && typeof pr.number !== "string") || typeof pr.title !== "string" || typeof pr.state !== "string" || typeof pr.url !== "string") throw new Error("GitHub returned incomplete pull request data");
  const headSha = typeof pr.headRefOid === "string" ? pr.headRefOid : undefined;
  if (headSha && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(headSha)) throw new Error("GitHub returned an invalid pull request head SHA");
  const baseRepository = pr.baseRepository && typeof pr.baseRepository === "object" && !Array.isArray(pr.baseRepository)
    ? (pr.baseRepository as Record<string, unknown>).nameWithOwner
    : undefined;
  const safeBaseRepository = typeof baseRepository === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(baseRepository) ? baseRepository : undefined;
  return { id: String(pr.number), title: pr.title, state: pr.state, url: pr.url, ...(headSha && { headSha }), ...(safeBaseRepository && { baseRepository: safeBaseRepository }) };
}
function parseCheckRuns(json: string): { checks: { name: string; state: PullRequestCheckState }[]; complete: boolean } {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || !Array.isArray((value as Record<string, unknown>).check_runs) || !Number.isInteger((value as Record<string, unknown>).total_count)) throw new Error("GitHub returned invalid check-run data");
  const response = value as { total_count: number; check_runs: unknown[] };
  const checks = response.check_runs.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("GitHub returned invalid check-run data");
    const check = entry as Record<string, unknown>;
    if (typeof check.name !== "string" || typeof check.status !== "string") throw new Error("GitHub returned incomplete check-run data");
    return { name: check.name, state: (check.status !== "completed" ? "pending" : check.conclusion === "success" ? "success" : "failure") as PullRequestCheckState };
  });
  return { checks, complete: response.total_count === response.check_runs.length };
}
function parseCommitStatuses(json: string): { state: string; checks: { name: string; state: PullRequestCheckState }[]; complete: boolean } {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || !["success", "failure", "pending"].includes(String((value as Record<string, unknown>).state)) || !Array.isArray((value as Record<string, unknown>).statuses) || !Number.isInteger((value as Record<string, unknown>).total_count)) {
    throw new Error("GitHub returned invalid commit-status data");
  }
  const response = value as { state: string; total_count: number; statuses: unknown[] };
  const checks = response.statuses.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("GitHub returned invalid commit-status data");
    const status = entry as Record<string, unknown>;
    if (typeof status.context !== "string" || typeof status.state !== "string") throw new Error("GitHub returned incomplete commit-status data");
    return { name: status.context, state: status.state === "success" ? "success" as const : status.state === "pending" ? "pending" as const : "failure" as const };
  });
  return { state: response.state, checks, complete: response.total_count === response.statuses.length };
}
function requireHeadDetails(pullRequest: PullRequest): { sha: string; repository: string } {
  const sha = required(pullRequest.headSha, "Pull request head SHA");
  const repository = required(pullRequest.baseRepository, "Pull request base repository");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error("GitHub returned invalid pull request head details");
  return { sha, repository };
}
export function createPullRequestClient(runtime: PullRequestRuntime = {}): PullRequestClient {
  const invoke = runtime.run ?? run;
  return {
    async create(options) {
      const title = required(options.title, "Pull request title");
      const args = ["pr", "create", "--title", title, "--body", options.body ?? ""];
      if (options.base) args.push("--base", required(options.base, "Base branch"));
      if (options.head) args.push("--head", required(options.head, "Head branch"));
      const url = await invoke("gh", args, options.repositoryPath, timeout(options));
      if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url)) throw new Error("GitHub CLI did not return a valid pull request URL");
      const json = await invoke("gh", ["pr", "view", url, "--json", "number,title,state,url,headRefOid,baseRepository"], options.repositoryPath, timeout(options));
      return parsePullRequest(json);
    },
    async read(options) {
      const id = required(options.pullRequestId, "Pull request ID");
      return parsePullRequest(await invoke("gh", ["pr", "view", id, "--json", "number,title,state,url,headRefOid,baseRepository"], options.repositoryPath, timeout(options)));
    },
    async checks(options) {
      const initial = requireHeadDetails(await this.read(options));
      const prefix = `repos/${initial.repository}/commits/${initial.sha}`;
      const [checkRunResponse, statusResponse] = await Promise.all([
        invoke("gh", ["api", `${prefix}/check-runs?per_page=100`], options.repositoryPath, timeout(options)),
        invoke("gh", ["api", `${prefix}/status?per_page=100`], options.repositoryPath, timeout(options)),
      ]);
      const checkRuns = parseCheckRuns(checkRunResponse);
      const commitStatus = parseCommitStatuses(statusResponse);
      const checks = [...checkRuns.checks, ...commitStatus.checks];
      const currentSha = requireHeadDetails(await this.read(options)).sha;
      const hasChecks = checks.length > 0;
      const hasFailedCheck = checks.some((check) => check.state === "failure") || commitStatus.state === "failure";
      const hasPendingCheck = checks.some((check) => check.state === "pending") || (commitStatus.state === "pending" && commitStatus.checks.length > 0);
      const incompleteData = !checkRuns.complete || !commitStatus.complete;
      const state: PullRequestCheckState = currentSha !== initial.sha
        ? "pending"
        : hasFailedCheck ? "failure" : !hasChecks || hasPendingCheck || incompleteData ? "pending" : "success";
      return {
        state,
        checkedSha: initial.sha,
        currentHeadSha: currentSha,
        checks,
        ...(currentSha !== initial.sha && { reason: "Pull request head changed while checks were being read." }),
        ...(currentSha === initial.sha && incompleteData && { reason: "GitHub returned an incomplete check list; merge remains blocked." }),
      };
    },
    async merge(options) {
      const id = required(options.pullRequestId, "Pull request ID");
      const method = options.mergeMethod ?? "squash";
      if (!["merge", "squash", "rebase"].includes(method)) throw new Error("Invalid pull request merge method");
      const checks = await this.checks(options);
      if (checks.state !== "success" || checks.checkedSha !== checks.currentHeadSha) {
        throw new Error(`Cannot merge pull request ${id}: checks are ${checks.state} for the current head`);
      }
      await invoke("gh", ["pr", "merge", id, `--${method}`, "--match-head-commit", checks.checkedSha], options.repositoryPath, timeout(options));
      return this.read(options);
    },
  };
}
export async function runPullRequestOperation(operation: "create" | "read" | "checks" | "merge", options: PullRequestOptions, runtime: PullRequestRuntime = {}): Promise<PullRequest | PullRequestCheckStatus> {
  required(options.repositoryPath, "Repository path");
  const provider = await resolveProvider(options);
  return createPullRequestClient(runtime)[operation]({ ...options, provider });
}
function opts(options: import("../workflow/types.js").ActionOptions<PullRequestOptions>): PullRequestOptions {
  return { ...options, repositoryPath: required(options.repositoryPath, "Repository path") };
}
export const createPullRequestAction: Action<PullRequestOptions> = { name: "Create pull request", description: "Creates a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("create", opts(options))); } };
export const readPullRequestAction: Action<PullRequestOptions> = { name: "Read pull request", description: "Reads a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("read", opts(options))); } };
export const checkPullRequestStatusAction: Action<PullRequestOptions> = { name: "Check pull request status", description: "Queries GitHub checks for the pull request's exact current head SHA.", async execute(options) { options.context.metadata.set(PULL_REQUEST_CHECK_STATUS, await runPullRequestOperation("checks", opts(options))); } };
export const pullRequestChecksPassed: Check<PullRequestOptions> = {
  name: "Pull request checks passed for current head",
  description: "Allows merging only after successful checks for the exact pull request head SHA.",
  check: ({ context }) => {
    const value = context.metadata.get(PULL_REQUEST_CHECK_STATUS);
    if (!value || typeof value !== "object") return "Pull request checks have not been verified.";
    const status = value as Partial<PullRequestCheckStatus>;
    const allChecksPassed = Array.isArray(status.checks) && status.checks.length > 0 &&
      status.checks.every((check) => check && check.state === "success" && typeof check.name === "string");
    return status.state === "success" && allChecksPassed && typeof status.checkedSha === "string" && status.checkedSha === status.currentHeadSha
      ? true
      : `Pull request checks are ${["success", "failure", "pending"].includes(String(status.state)) ? status.state : "unverified"}; merge is blocked.`;
  },
};
export const mergePullRequestAction: Action<PullRequestOptions> = { name: "Merge pull request", description: "Merges only after successful GitHub checks for the unchanged head SHA.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("merge", opts(options)) as PullRequest); } };
export const createPullRequestStep: Step<PullRequestOptions> = { name: "Create pull request", description: "Creates a provider-neutral pull request.", action: createPullRequestAction };
export const readPullRequestStep: Step<PullRequestOptions> = { name: "Read pull request", description: "Reads a provider-neutral pull request.", action: readPullRequestAction };
export const checkPullRequestStatusStep: Step<PullRequestOptions> = { name: "Check pull request status", description: "Verifies provider checks for the exact pull request head SHA.", action: checkPullRequestStatusAction };
export const mergePullRequestStep: Step<PullRequestOptions> = { name: "Merge pull request", description: "Merges only after the verified pull-request checks pass.", preExecutionGate: pullRequestChecksPassed, action: mergePullRequestAction };
