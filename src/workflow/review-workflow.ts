import type { Workflow } from "./types.js";
import type { ReviewBeadOptions } from "./review-bead-types.js";
import {
  createFindingBeadsStep,
  approveFindingsStep,
  reviewImplementationStep,
  reviewRepositoryStep,
  selectClosedBeadStep,
  selectReviewModelStep,
} from "./steps/code/review-closed-bead.js";

export const reviewWorkflow: Workflow<ReviewBeadOptions> = {
  name: "Review closed feature bead",
  description: "Compare a repository's current implementation with a selected closed bead and open one bead per concrete gap.",
  startStep: "Choose repository",
  steps: [reviewRepositoryStep, selectClosedBeadStep, selectReviewModelStep, reviewImplementationStep, approveFindingsStep, createFindingBeadsStep],
};
