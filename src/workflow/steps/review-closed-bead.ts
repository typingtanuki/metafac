import type { Check, Step } from "../types.js";
import { createFindingBeadsAction } from "../actions/create-finding-beads.js";
import { reviewRepositoryCheck } from "../checks/review-repository.js";
import { promptForReviewRepositoryAction } from "../actions/prompt-for-review-repository.js";
import { reviewClosedBeadAction } from "../actions/review-closed-bead.js";
import { selectClosedBeadAction } from "../actions/select-closed-bead.js";
import { selectReviewModelAction } from "../actions/select-review-model.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

const findingsExist: Check<ReviewBeadOptions> = {
  name: "Review found issues",
  description: "Creates follow-up beads only when the implementation review found gaps.",
  check: ({ findings }) => findings?.length ? true : "No implementation issues were found.",
};

export const reviewRepositoryStep: Step<ReviewBeadOptions> = {
  name: "Choose repository",
  description: "Collects the repository to inspect.",
  action: promptForReviewRepositoryAction,
  next: "Choose closed bead",
};

export const selectClosedBeadStep: Step<ReviewBeadOptions> = {
  name: "Choose closed bead",
  description: "Lists closed Beads issues in the repository and lets the user select one.",
  preExecutionGate: reviewRepositoryCheck,
  action: selectClosedBeadAction,
  next: "Select review model",
};

export const selectReviewModelStep: Step<ReviewBeadOptions> = {
  name: "Select review model",
  description: "Selects one pi model for the review.",
  action: selectReviewModelAction,
  next: "Review implementation",
};

export const reviewImplementationStep: Step<ReviewBeadOptions> = {
  name: "Review implementation",
  description: "Checks the current checkout against the selected bead and records actionable gaps.",
  action: reviewClosedBeadAction(),
  next: "Create finding beads",
};

export const createFindingBeadsStep: Step<ReviewBeadOptions> = {
  name: "Create finding beads",
  description: "Creates one open, source-linked bug bead for every review finding.",
  preExecutionSwitch: findingsExist,
  action: createFindingBeadsAction,
};
