import type { Step } from "../types.js";
import { reviewFeatureAction } from "../actions/review-feature.js";
import { reviewApprovedCheck } from "../checks/review-approved.js";
import { reviewRetryLimitCheck } from "../checks/review-retry-limit.js";
import type { FactoryOptions } from "./types.js";

export const reviewFeatureStep: Step<FactoryOptions> = {
  name: "Review feature",
  description: "Reviews the developer's changes and routes approval to commit or requested changes back to development.",
  action: reviewFeatureAction,
  postExecutionGate: reviewRetryLimitCheck,
  next: {
    check: reviewApprovedCheck,
    onPass: "Commit feature",
    onFailure: "Develop feature",
  },
};
