import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { runPullRequestOperation, type PullRequestOptions } from "../../integrations/pull-requests.js";

export const PULL_REQUEST_RESULT = "pullRequestResult";
export const PULL_REQUEST_CHECK_STATUS = "pullRequestCheckStatus";
const inputSchema = z.object({
  repositoryPath: z.string().describe("Path to the Git repository containing the pull request."),
  provider: z.literal("github").optional().describe("Optional pull request provider; only GitHub is supported."),
  title: z.string().optional().describe("Optional title for a pull request being created."),
  body: z.string().optional().describe("Optional description for a pull request being created."),
  base: z.string().optional().describe("Optional target branch for a pull request."),
  head: z.string().optional().describe("Optional source branch for a pull request."),
  pullRequestId: z.string().optional().describe("Optional provider-specific pull request identifier."),
  mergeMethod: z.enum(["merge", "squash", "rebase"]).optional().describe("Optional method used to merge the pull request."),
  timeoutMs: z.number().optional().describe("Optional operation timeout in milliseconds."),
}).describe("Inputs for a pull request provider operation.");
const contextSchema = z.object({}).describe("No workflow context values are required.");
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
