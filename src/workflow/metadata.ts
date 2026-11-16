export const BEADS_ENABLED = "beadsEnabled";
export const BEAD_ID = "beadId";
export const BEAD_CLOSED = "beadClosed";
export const TASK_TRACKER_PROVIDER = "taskTrackerProvider";
export const TASK_TRACKER_ID = "taskTrackerId";
export const TASK_TRACKER_CLOSED = "taskTrackerClosed";
export const COMMIT_ID = "commitId";
export const FINDING_BEAD_IDS = "findingBeadIds";
export const FINDINGS_APPROVED = "findingsApproved";
export const PI_MODEL = "piModel";
export const DEVELOPER_MODEL = "developer";
export const REVIEWER_MODEL = "reviewer";
export type ModelRole = typeof DEVELOPER_MODEL | typeof REVIEWER_MODEL;
export const piModelKey = <Role extends ModelRole>(role: Role): `${typeof PI_MODEL}:${Role}` => `${PI_MODEL}:${role}`;
export const REVIEW_APPROVED = "reviewApproved";
export const QUALITY_REVIEW_FEEDBACK = "qualityReviewFeedback";
export const REQUEST_REVIEW_FEEDBACK = "requestReviewFeedback";
export const REVIEW_RETRIES = "reviewRetries";
export const LAST_REVIEW_FEEDBACK = "lastReviewFeedback";
export const PROJECT_VALIDATION_RESULTS = "projectValidationResults";
export const PROJECT_VALIDATION_RETRIES = "projectValidationRetries";
export const PROJECT_VALIDATION_FEEDBACK = "projectValidationFeedback";
export const QUALITY_REVIEW_SOURCE = "qualityReviewSourceFingerprint";
export const REQUEST_REVIEW_SOURCE = "requestReviewSourceFingerprint";
export const VALIDATED_SOURCE = "validatedSourceFingerprint";
export const PROJECT_VALIDATION_EVIDENCE = "projectValidationEvidence";
export const TECHNOLOGY_COMMAND_EVIDENCE = "technologyCommandEvidence";
export const REVIEW_OUTCOMES = "reviewOutcomes";
export const WORKFLOW_DEFINITION_FINGERPRINT = "workflowDefinitionFingerprint";

function feedbackFor(metadata: ReadonlyMap<string, unknown>, key: string): string[] {
  const feedback = metadata.get(key);
  return Array.isArray(feedback) ? feedback.filter((item): item is string => typeof item === "string") : [];
}

export function getReviewFeedback(metadata: ReadonlyMap<string, unknown>): string[] {
  return [...feedbackFor(metadata, QUALITY_REVIEW_FEEDBACK), ...feedbackFor(metadata, REQUEST_REVIEW_FEEDBACK)];
}
