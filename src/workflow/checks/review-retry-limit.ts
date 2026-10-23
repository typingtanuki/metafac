import type { Check } from "../types.js";
import { getReviewFeedback, LAST_REVIEW_FEEDBACK, REVIEW_APPROVED, REVIEW_RETRIES } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

const MAX_REVIEW_FAILURES = 5;

export const reviewRetryLimitCheck: Check<FactoryOptions> = {
  name: "Review retry limit",
  description: "Fails on the fifth rejected review so the graph never starts a sixth retry cycle.",
  check: ({ context }) => {
    const retries = Number(context.metadata.get(REVIEW_RETRIES) ?? 0);
    if (context.metadata.get(REVIEW_APPROVED) === true || retries < MAX_REVIEW_FAILURES) return true;
    const latest = context.metadata.get(LAST_REVIEW_FEEDBACK);
    const feedback = typeof latest === "string" ? latest : getReviewFeedback(context.metadata).at(-1) ?? "No reviewer details were recorded.";
    return `Review failed ${MAX_REVIEW_FAILURES} times; not retrying again: ${feedback}`;
  },
};
