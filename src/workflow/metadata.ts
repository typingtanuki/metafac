export const BEADS_ENABLED = "beadsEnabled";
export const BEAD_ID = "beadId";
export const BEAD_CLOSED = "beadClosed";
export const COMMIT_ID = "commitId";
export const FINDING_BEAD_IDS = "findingBeadIds";
export const PI_MODEL = "piModel";
export const DEVELOPER_MODEL = "developer";
export const REVIEWER_MODEL = "reviewer";
export type ModelRole = typeof DEVELOPER_MODEL | typeof REVIEWER_MODEL;
export const piModelKey = (role: ModelRole) => `${PI_MODEL}:${role}`;
export const REVIEW_APPROVED = "reviewApproved";
export const QUALITY_REVIEW_FEEDBACK = "qualityReviewFeedback";
export const REQUEST_REVIEW_FEEDBACK = "requestReviewFeedback";
export const REVIEW_RETRIES = "reviewRetries";
export const LAST_REVIEW_FEEDBACK = "lastReviewFeedback";

function feedbackFor(metadata: ReadonlyMap<string, unknown>, key: string): string[] {
  const feedback = metadata.get(key);
  return Array.isArray(feedback) ? feedback.filter((item): item is string => typeof item === "string") : [];
}

export function getReviewFeedback(metadata: ReadonlyMap<string, unknown>): string[] {
  return [...feedbackFor(metadata, QUALITY_REVIEW_FEEDBACK), ...feedbackFor(metadata, REQUEST_REVIEW_FEEDBACK)];
}
