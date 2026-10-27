import { z } from "zod";
import { QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED } from "../metadata.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({});
const contextSchema = z.object({
  [REVIEW_APPROVED]: z.boolean().optional(),
  [QUALITY_REVIEW_SOURCE]: z.string().optional(),
  [REQUEST_REVIEW_SOURCE]: z.string().optional(),
});

export const reviewApprovedCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "review-approved",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Reviewer approved implementation",
    "Routes an approved implementation to commit and requested changes back to development.",
    "Evaluates the approval state recorded by the reviewer.",
  ),
  evaluate: (_input, context) => context[REVIEW_APPROVED] === true ? true : "Reviewer requested changes.",
};

export const bothReviewsCoverSameSourceCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "both-reviews-cover-same-source",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Both reviews cover the same source tree",
    "Requires code-quality and request-compliance approvals for an identical source snapshot.",
    "Verifies reviewer approval and that both reviews recorded the same source snapshot.",
  ),
  evaluate: (_input, context) => {
    if (context[REVIEW_APPROVED] !== true) return "Reviewer requested changes.";
    const qualitySource = context[QUALITY_REVIEW_SOURCE];
    const requestSource = context[REQUEST_REVIEW_SOURCE];
    return typeof qualitySource === "string" && qualitySource === requestSource
      ? true
      : "The source tree changed between reviews; repeat both reviews against the same snapshot.";
  },
};
