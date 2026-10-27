import type { Step } from "../../types.js";
import type { PullRequestOptions } from "../../../integrations/pull-requests.js";
import { checkPullRequestStatusAction, createPullRequestAction, mergePullRequestAction, readPullRequestAction } from "../../actions/pull-requests.js";
import { pullRequestChecksPassed } from "../../checks/pull-requests.js";

export const createPullRequestStep: Step<PullRequestOptions> = { name: "Create pull request", description: "Creates a provider-neutral pull request.", action: createPullRequestAction };
export const readPullRequestStep: Step<PullRequestOptions> = { name: "Read pull request", description: "Reads a provider-neutral pull request.", action: readPullRequestAction };
export const checkPullRequestStatusStep: Step<PullRequestOptions> = { name: "Check pull request status", description: "Verifies provider checks for the exact pull request head SHA.", action: checkPullRequestStatusAction };
export const mergePullRequestStep: Step<PullRequestOptions> = { name: "Merge pull request", description: "Merges only after the verified pull-request checks pass.", preExecutionGate: pullRequestChecksPassed, action: mergePullRequestAction };
