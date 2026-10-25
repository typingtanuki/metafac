import type { Check } from "../types.js";
import { QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

export const reviewApprovedCheck: Check<FactoryOptions> = {
  name: "Reviewer approved implementation",
  description: "Routes an approved implementation to commit and requested changes back to development.",
  check: ({ context }) => context.metadata.get(REVIEW_APPROVED) === true ? true : "Reviewer requested changes.",
};

export const bothReviewsCoverSameSourceCheck: Check<FactoryOptions> = {
  name: "Both reviews cover the same source tree",
  description: "Requires code-quality and request-compliance approvals for an identical source snapshot.",
  check: ({ context }) => {
    if (context.metadata.get(REVIEW_APPROVED) !== true) return "Reviewer requested changes.";
    const qualitySource = context.metadata.get(QUALITY_REVIEW_SOURCE);
    const requestSource = context.metadata.get(REQUEST_REVIEW_SOURCE);
    return typeof qualitySource === "string" && qualitySource === requestSource
      ? true
      : "The source tree changed between reviews; repeat both reviews against the same snapshot.";
  },
};
