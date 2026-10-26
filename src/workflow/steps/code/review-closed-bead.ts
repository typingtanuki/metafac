import type { Step } from "../../types.js";
import { createFindingBeadsAction } from "../../actions/create-finding-beads.js";
import { approveFindingsStep, createFindingApprovalSwitch } from "../../actions/approve-review-findings.js";
import { reviewRepositoryCheck } from "../../checks/review-repository.js";
import { promptForReviewRepositoryAction } from "../../actions/prompt-for-review-repository.js";
import { reviewClosedBeadAction } from "../../actions/review-closed-bead.js";
import { selectClosedBeadAction } from "../../actions/select-closed-bead.js";
import { REVIEWER_MODEL } from "../../metadata.js";
import { selectModelStep } from "../triage/select-model.js";
import type { ReviewBeadOptions } from "../../review-bead-types.js";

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
  next: "Select reviewer model",
};

export const selectReviewModelStep = selectModelStep<ReviewBeadOptions>(REVIEWER_MODEL, "Review implementation");

export const reviewImplementationStep: Step<ReviewBeadOptions> = {
  name: "Review implementation",
  description: "Checks the current checkout against the selected bead and records actionable gaps.",
  action: reviewClosedBeadAction(),
  next: "Approve findings",
};

export { approveFindingsStep };

export const createFindingBeadsStep: Step<ReviewBeadOptions> = {
  name: "Create finding beads",
  description: "Creates one open, source-linked bug bead for every approved review finding.",
  preExecutionSwitch: createFindingApprovalSwitch,
  action: createFindingBeadsAction(),
};
