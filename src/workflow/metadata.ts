export const BEADS_ENABLED = "beadsEnabled";
export const BEAD_ID = "beadId";
export const PI_MODEL = "piModel";
export const REVIEW_APPROVED = "reviewApproved";
export const REVIEW_FEEDBACK = "reviewFeedback";
export const REVIEW_RETRIES = "reviewRetries";

export function getReviewFeedback(metadata: ReadonlyMap<string, unknown>): string[] {
  const feedback = metadata.get(REVIEW_FEEDBACK);
  return Array.isArray(feedback) ? feedback.filter((item): item is string => typeof item === "string") : [];
}
