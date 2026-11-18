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
  steps.push({
    name: "Open pull request",
    description: "Publish a review-ready pull request only after the review gate passes.",
    preExecutionGate: actions.reviewPassed,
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
