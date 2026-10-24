import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const PULL_REQUEST_RESULT = "pullRequestResult";
export type PullRequestProvider = "github";
export type PullRequest = { id: string; title: string; state: string; url: string };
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
  return { id: String(pr.number), title: pr.title, state: pr.state, url: pr.url };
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
      const json = await invoke("gh", ["pr", "view", url, "--json", "number,title,state,url"], options.repositoryPath, timeout(options));
      return parsePullRequest(json);
    },
    async read(options) {
      const id = required(options.pullRequestId, "Pull request ID");
      return parsePullRequest(await invoke("gh", ["pr", "view", id, "--json", "number,title,state,url"], options.repositoryPath, timeout(options)));
    },
    async merge(options) {
      const id = required(options.pullRequestId, "Pull request ID");
      const method = options.mergeMethod ?? "squash";
      if (!["merge", "squash", "rebase"].includes(method)) throw new Error("Invalid pull request merge method");
      await invoke("gh", ["pr", "merge", id, `--${method}`], options.repositoryPath, timeout(options));
      return this.read(options);
    },
  };
}
export async function runPullRequestOperation(operation: "create" | "read" | "merge", options: PullRequestOptions, runtime: PullRequestRuntime = {}): Promise<PullRequest> {
  required(options.repositoryPath, "Repository path");
  const provider = await resolveProvider(options);
  return createPullRequestClient(runtime)[operation]({ ...options, provider });
}
function opts(options: import("../workflow/types.js").ActionOptions<PullRequestOptions>): PullRequestOptions {
  return { ...options, repositoryPath: required(options.repositoryPath, "Repository path") };
}
export const createPullRequestAction: Action<PullRequestOptions> = { name: "Create pull request", description: "Creates a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("create", opts(options))); } };
export const readPullRequestAction: Action<PullRequestOptions> = { name: "Read pull request", description: "Reads a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("read", opts(options))); } };
export const mergePullRequestAction: Action<PullRequestOptions> = { name: "Merge pull request", description: "Merges a pull request using the explicitly selected merge method.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("merge", opts(options))); } };
export const createPullRequestStep: Step<PullRequestOptions> = { name: "Create pull request", description: "Creates a provider-neutral pull request.", action: createPullRequestAction };
export const readPullRequestStep: Step<PullRequestOptions> = { name: "Read pull request", description: "Reads a provider-neutral pull request.", action: readPullRequestAction };
export const mergePullRequestStep: Step<PullRequestOptions> = { name: "Merge pull request", description: "Merges a provider-neutral pull request.", action: mergePullRequestAction };
