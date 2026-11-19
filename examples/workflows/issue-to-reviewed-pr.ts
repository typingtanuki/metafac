import { z } from "zod";
import { workingTreeFingerprint } from "metafac/integrations/source-snapshot";
import { projectValidationsPassedCheck } from "metafac/workflow/checks/project-validation";
import { PROJECT_VALIDATION_RESULTS, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE } from "metafac/workflow/metadata";

import type { Action, Check, Step, Workflow } from "metafac/workflow/types";

export type IssueToReviewedPrActions<T extends object> = {
  classifyAndConfirm: Action<T>;
  analyzeAndSpecify: Action<T>;
  implement: Action<T>;
  validate: Action<T>;
  review: Action<T>;
  reviewPassed: Check<T>;
  openPullRequest: Action<T>;
};

/** Builds an opt-in graph; it performs no work until the caller invokes runWorkflow. */
export function createIssueToReviewedPrWorkflow<T extends object>(
  actions: IssueToReviewedPrActions<T>,
): Workflow<T> {
  const stages: Array<[string, string, Action<T>]> = [
    ["Classify issue", "Confirm the request is in scope and identify its work type.", actions.classifyAndConfirm],
    ["Analyze and specify", "Inspect the repository and record a code-grounded implementation plan.", actions.analyzeAndSpecify],
    ["Implement", "Implement the agreed specification.", actions.implement],
    ["Validate", "Run the selected project checks and retain their evidence.", actions.validate],
    ["Review", "Review the implementation and record findings.", actions.review],
  ];
  const steps: Step<T>[] = stages.map(([name, description, action], index) => ({
    name,
    description,
    action,
    next: stages[index + 1]?.[0] ?? "Open pull request",
  }));
  steps[steps.length - 1]!.postExecutionGate = actions.reviewPassed;

  steps.push({
    name: "Open pull request",
    description: "Publish a review-ready pull request only after source-bound validation and review evidence pass.",
    preExecutionGate: createSourceBoundPullRequestGate<T>(),
    action: actions.openPullRequest,
  });
  return {
    name: "Issue to reviewed pull request",
    description: "Caller-owned issue triage, implementation, validation, review, and gated PR creation.",
    startStep: "Classify issue",
    maxStepExecutions: steps.length,
    steps,
  };
}

const pullRequestGateInputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Local repository whose current source tree must match validation and review evidence."),
}).describe("Repository input for the final source-freshness gate.");
const pullRequestGateContextSchema = z.object({
  [PROJECT_VALIDATION_RESULTS]: z.unknown().optional().describe("Results recorded by the project validation action."),
  [QUALITY_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the quality reviewer."),
  [REQUEST_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the request-compliance reviewer."),
}).describe("Project validation and source fingerprints recorded by the caller-owned actions.");

/** Blocks PR creation unless required checks passed and validation/review evidence matches the current tree. */
function createSourceBoundPullRequestGate<T extends object>(): Check<T, typeof pullRequestGateInputSchema, typeof pullRequestGateContextSchema> {
  return {
    id: "source-bound-pull-request-evidence",
    inputSchema: pullRequestGateInputSchema,
    contextSchema: pullRequestGateContextSchema,
    describe: () => ({
      title: "Source-bound pull-request evidence",
      summary: "Requires passing project checks and review evidence for the current source tree.",
      description: "Rejects missing required checks, missing review fingerprints, failed or unstable validation, and evidence bound to a stale source snapshot.",
      resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] },
      effects: [],
      credentials: [],
      requiredTools: [],
    }),
    async evaluate(input, context) {
      const validationContext = projectValidationsPassedCheck.contextSchema.safeParse(context);
      if (!validationContext.success) return "Project validation evidence is missing or malformed.";
      const qualitySource = context[QUALITY_REVIEW_SOURCE];
      const requestSource = context[REQUEST_REVIEW_SOURCE];
      if (!qualitySource || !requestSource) return "Both quality and request-compliance review evidence are required.";
      const validation = projectValidationsPassedCheck.evaluate(input, validationContext.data);
      if (validation !== true) return validation;
      const results = validationContext.data[PROJECT_VALIDATION_RESULTS];
      if (!results) return "Project validation did not produce results.";
      const currentSource = await workingTreeFingerprint(input.repositoryPath);
      if (results.sourceFingerprint !== currentSource ||
          qualitySource !== currentSource ||
          requestSource !== currentSource) {
        return "Validation and review evidence is stale for the current source tree.";
      }
      return true;
    },
  };
}
