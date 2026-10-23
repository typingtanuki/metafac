import type { Check } from "../types.js";
import { getReviewFeedback, REVIEW_APPROVED, REVIEW_RETRIES } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

const MAX_REVIEW_RETRIES = 5;

export const reviewRetryLimitCheck: Check<FactoryOptions> = {
  name: "Review retry limit",
  description: "Fails after five requested implementation retries to prevent an endless graph cycle.",
  check: ({ metadata }) => {
    const retries = Number(metadata.get(REVIEW_RETRIES) ?? 0);
    if (metadata.get(REVIEW_APPROVED) === true || retries <= MAX_REVIEW_RETRIES) return true;
    const feedback = getReviewFeedback(metadata).at(-1) ?? "No reviewer details were recorded.";
    return `Review did not approve the implementation after ${MAX_REVIEW_RETRIES} retries: ${feedback}`;
  },
};
