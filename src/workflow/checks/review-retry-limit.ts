import { z } from "zod";
import { getReviewFeedback, LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, REVIEW_APPROVED, REVIEW_RETRIES } from "../metadata.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const MAX_REVIEW_FAILURES = 5;
const inputSchema = z.object({});
const contextSchema = z.object({
  [REVIEW_RETRIES]: z.number().optional(),
  [REVIEW_APPROVED]: z.boolean().optional(),
  [LAST_REVIEW_FEEDBACK]: z.string().optional(),
  [QUALITY_REVIEW_FEEDBACK]: z.array(z.string()).optional(),
  [REQUEST_REVIEW_FEEDBACK]: z.array(z.string()).optional(),
});

export const reviewRetryLimitCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "review-retry-limit",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Review retry limit",
    "Fails on the fifth rejected review so the graph never starts a sixth retry cycle.",
    "Stops another review cycle after five rejected reviews and includes the latest feedback.",
  ),
  evaluate: (_input, context) => {
    const retries = Number(context[REVIEW_RETRIES] ?? 0);
    if (context[REVIEW_APPROVED] === true || retries < MAX_REVIEW_FAILURES) return true;
    const latest = context[LAST_REVIEW_FEEDBACK];
    const feedback = typeof latest === "string" ? latest : getReviewFeedback(new Map(Object.entries(context))).at(-1) ?? "No reviewer details were recorded.";
    return `Review failed ${MAX_REVIEW_FAILURES} times; not retrying again: ${feedback}`;
  },
};
