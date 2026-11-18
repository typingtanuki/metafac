import { z } from "zod";
import type { PullRequestCheckStatus } from "../integrations/pull-requests.js";

const shaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);
const checkStatusSchema = z.object({
  state: z.enum(["success", "failure", "pending"]),
  checkedSha: shaSchema,
  currentHeadSha: shaSchema,
  checks: z.array(z.object({ name: z.string().min(1).max(200), state: z.enum(["success", "failure", "pending"]) }).strict()).max(500),
  reason: z.string().max(2000).optional(),
}).strict();
export type CiFollowUpRequest = Readonly<{ pullRequestId: string; headSha: string; failedChecks: readonly string[]; title: string; description: string }>;
export type CiFollowUpResult = Readonly<{
  status: "created" | "not-needed" | "pending" | "stale" | "denied";
  headSha: string;
  failedChecks: readonly string[];
  followUpId?: string;
}>;
export type CiFollowUpRuntime = {
  authorize?: (request: CiFollowUpRequest) => boolean | Promise<boolean>;
  createFollowUp?: (request: CiFollowUpRequest) => string | Promise<string>;
};

/** Creates follow-up work only for a failing check result bound to the exact current PR head and explicit host approval. */
export async function submitCiFailureFollowUp(
  input: { pullRequestId: string; expectedHeadSha: string; checks: PullRequestCheckStatus; title: string },
  runtime: CiFollowUpRuntime,
): Promise<CiFollowUpResult> {
  const pullRequestId = z.string().trim().min(1).max(200).parse(input.pullRequestId);
  const expectedHeadSha = shaSchema.parse(input.expectedHeadSha);
  const checks = checkStatusSchema.parse(input.checks);
  if (checks.checkedSha !== expectedHeadSha || checks.currentHeadSha !== expectedHeadSha) {
    return Object.freeze({ status: "stale", headSha: expectedHeadSha, failedChecks: Object.freeze([]) });
  }
  if (checks.state === "pending") return Object.freeze({ status: "pending", headSha: expectedHeadSha, failedChecks: Object.freeze([]) });
  const failedChecks = checks.checks.filter((check) => check.state === "failure").map((check) => check.name);
  if (checks.state !== "failure" || failedChecks.length === 0) return Object.freeze({ status: "not-needed", headSha: expectedHeadSha, failedChecks: Object.freeze([]) });
  if (typeof runtime.authorize !== "function" || typeof runtime.createFollowUp !== "function") throw new Error("CI follow-up requires separate authorization and creation callbacks");
  const request: CiFollowUpRequest = Object.freeze({
    pullRequestId,
    headSha: expectedHeadSha,
    failedChecks: Object.freeze(failedChecks),
    title: z.string().trim().min(1).max(300).parse(input.title),
    description: `CI failed for pull request ${pullRequestId} at ${expectedHeadSha}: ${failedChecks.join(", ")}`,
  });
  if (!await runtime.authorize(request)) return Object.freeze({ status: "denied", headSha: expectedHeadSha, failedChecks: request.failedChecks });
  const followUpId = z.string().trim().min(1).max(300).parse(await runtime.createFollowUp(request));
  return Object.freeze({ status: "created", headSha: expectedHeadSha, failedChecks: request.failedChecks, followUpId });
}
