import type { Action, ActionOptions } from "../types.js";
import { runPullRequestOperation, type PullRequest, type PullRequestOptions } from "../../integrations/pull-requests.js";

export const PULL_REQUEST_RESULT = "pullRequestResult";
export const PULL_REQUEST_CHECK_STATUS = "pullRequestCheckStatus";

function optionsFrom(action: ActionOptions<PullRequestOptions>): PullRequestOptions {
  if (typeof action.repositoryPath !== "string" || !action.repositoryPath.trim() || action.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  return {
    repositoryPath: action.repositoryPath.trim(),
    provider: action.provider,
    title: action.title,
    body: action.body,
    base: action.base,
    head: action.head,
    pullRequestId: action.pullRequestId,
    mergeMethod: action.mergeMethod,
    timeoutMs: action.timeoutMs,
  };
}

export const createPullRequestAction: Action<PullRequestOptions> = { name: "Create pull request", description: "Creates a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("create", optionsFrom(options))); } };
export const readPullRequestAction: Action<PullRequestOptions> = { name: "Read pull request", description: "Reads a pull request through the configured provider.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("read", optionsFrom(options))); } };
export const checkPullRequestStatusAction: Action<PullRequestOptions> = { name: "Check pull request status", description: "Queries GitHub checks for the pull request's exact current head SHA.", async execute(options) { options.context.metadata.set(PULL_REQUEST_CHECK_STATUS, await runPullRequestOperation("checks", optionsFrom(options))); } };
export const mergePullRequestAction: Action<PullRequestOptions> = { name: "Merge pull request", description: "Merges only after successful GitHub checks for the unchanged head SHA.", async execute(options) { options.context.metadata.set(PULL_REQUEST_RESULT, await runPullRequestOperation("merge", optionsFrom(options)) as PullRequest); } };
