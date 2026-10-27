import { z } from "zod";
import { PULL_REQUEST_CHECK_STATUS } from "../actions/pull-requests.js";
import { checkPullRequestChecksPassed, type PullRequestOptions } from "../../integrations/pull-requests.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string().describe("Repository directory containing the pull request.") }).describe("Repository to inspect for pull request check status.");
const contextSchema = z.object({ [PULL_REQUEST_CHECK_STATUS]: z.object({
  state: z.enum(["success", "failure", "pending"]).describe("Overall status reported for the pull request checks."),
  checkedSha: z.string().describe("Commit SHA for which the checks were evaluated."),
  currentHeadSha: z.string().describe("Current pull request head commit SHA."),
  checks: z.array(z.object({ name: z.string().describe("Name of an individual status check."), state: z.enum(["success", "failure", "pending"]).describe("Outcome of this status check.") }).describe("One status check reported for the pull request.")).describe("Individual checks associated with the pull request."),
  reason: z.string().optional().describe("Explanation for the overall check status, when provided."),
}).describe("Pull request check status recorded by the pull-request action.") }).describe("Workflow context containing the stored pull request status.");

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
