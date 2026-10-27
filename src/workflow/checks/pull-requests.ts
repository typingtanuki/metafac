import type { Check, CheckOptions } from "../types.js";
import { PULL_REQUEST_CHECK_STATUS } from "../actions/pull-requests.js";
import { checkPullRequestChecksPassed, type PullRequestOptions } from "../../integrations/pull-requests.js";

export const pullRequestChecksPassed: Check<PullRequestOptions> = {
  name: "Pull request checks passed for current head",
  description: "Allows merging only after successful checks for the exact pull request head SHA.",
  check: ({ context }: CheckOptions<PullRequestOptions>) =>
    checkPullRequestChecksPassed(context.metadata.get(PULL_REQUEST_CHECK_STATUS)),
};
