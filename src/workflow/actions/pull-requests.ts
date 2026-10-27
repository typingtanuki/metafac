import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { runPullRequestOperation, type PullRequestOptions } from "../../integrations/pull-requests.js";

export const PULL_REQUEST_RESULT = "pullRequestResult";
export const PULL_REQUEST_CHECK_STATUS = "pullRequestCheckStatus";
const inputSchema = z.object({
  repositoryPath: z.string(),
  provider: z.literal("github").optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  base: z.string().optional(),
  head: z.string().optional(),
  pullRequestId: z.string().optional(),
  mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
  timeoutMs: z.number().optional(),
});
const contextSchema = z.object({});
type Operation = "create" | "read" | "checks" | "merge";

function action(operation: Operation, id: string, title: string, description: string): Action<PullRequestOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id,
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title, summary: description, description, resultSchema: { type: "null" }, effects: [operation === "read" || operation === "checks" ? "network-read" : "remote-write"], credentials: ["github"], requiredTools: [] };
    },
    async run(input, _context, runtime) {
      if (!runtime) throw new Error(`${title} requires workflow runtime context`);
      const result = await runPullRequestOperation(operation, optionsFrom(input));
      runtime.workflowContext.metadata.set(operation === "checks" ? PULL_REQUEST_CHECK_STATUS : PULL_REQUEST_RESULT, result);
      return null;
    },
  };
}

function optionsFrom(options: PullRequestOptions): PullRequestOptions {
  if (typeof options.repositoryPath !== "string" || !options.repositoryPath.trim() || options.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  return {
    repositoryPath: options.repositoryPath.trim(),
    provider: options.provider,
    title: options.title,
    body: options.body,
    base: options.base,
    head: options.head,
    pullRequestId: options.pullRequestId,
    mergeMethod: options.mergeMethod,
    timeoutMs: options.timeoutMs,
  };
}

export const createPullRequestAction = action("create", "create-pull-request", "Create pull request", "Creates a pull request through the configured provider.");
export const readPullRequestAction = action("read", "read-pull-request", "Read pull request", "Reads a pull request through the configured provider.");
export const checkPullRequestStatusAction = action("checks", "check-pull-request-status", "Check pull request status", "Queries GitHub checks for the pull request's exact current head SHA.");
export const mergePullRequestAction = action("merge", "merge-pull-request", "Merge pull request", "Merges only after successful GitHub checks for the unchanged head SHA.");
