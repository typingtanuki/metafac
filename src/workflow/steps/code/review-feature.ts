import type { Step } from "../../types.js";
import { reviewFeatureAction } from "../../actions/review-feature.js";
import { bothReviewsCoverSameSourceCheck, reviewApprovedCheck } from "../../checks/review-approved.js";
import { reviewRetryLimitCheck } from "../../checks/review-retry-limit.js";
import type { FactoryOptions } from "../types.js";

export const reviewCodeQualityStep: Step<FactoryOptions> = {
  name: "Review code quality",
  description: "Checks code quality and adherence to repository standards.",
  action: reviewFeatureAction("quality"),
  postExecutionGate: reviewRetryLimitCheck,
  next: { check: reviewApprovedCheck, onPass: "Review request compliance", onFailure: "Develop feature" },
};

export const reviewRequestComplianceStep: Step<FactoryOptions> = {
  name: "Review request compliance",
  description: "Checks that the implementation matches the user's request.",
  action: reviewFeatureAction("request"),
  postExecutionGate: reviewRetryLimitCheck,
  next: { check: bothReviewsCoverSameSourceCheck, onPass: "Validate project", onFailure: "Develop feature" },
};
