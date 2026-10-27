import { z } from "zod";
import { PULL_REQUEST_CHECK_STATUS } from "../actions/pull-requests.js";
import { checkPullRequestChecksPassed, type PullRequestOptions } from "../../integrations/pull-requests.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string() });
const contextSchema = z.object({ [PULL_REQUEST_CHECK_STATUS]: z.object({
  state: z.enum(["success", "failure", "pending"]),
  checkedSha: z.string(),
  currentHeadSha: z.string(),
  checks: z.array(z.object({ name: z.string(), state: z.enum(["success", "failure", "pending"]) })),
  reason: z.string().optional(),
}) });

export const pullRequestChecksPassed: Check<PullRequestOptions, typeof inputSchema, typeof contextSchema> = {
  id: "pull-request-checks-passed",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Pull request checks passed for current head",
    "Allows merging only after successful checks for the exact pull request head SHA.",
    "Evaluates the stored pull request check status and requires success for the current head SHA.",
  ),
  evaluate: (_input, context) => checkPullRequestChecksPassed(context[PULL_REQUEST_CHECK_STATUS]),
};
