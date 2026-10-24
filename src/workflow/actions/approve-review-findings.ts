import { confirm } from "@inquirer/prompts";
import type { Action, Check, Step } from "../types.js";
import { FINDINGS_APPROVED } from "../metadata.js";
import type { ReviewBeadOptions, ReviewFinding } from "../review-bead-types.js";

export type ConfirmFindings = (findings: ReviewFinding[]) => Promise<boolean>;
const confirmFindings: ConfirmFindings = async (findings) => confirm({
  message: `Create ${findings.length} follow-up bug bead${findings.length === 1 ? "" : "s"}?`,
  default: false,
});

export const findingsExist: Check<ReviewBeadOptions> = {
  name: "Review found issues",
  description: "Only requests approval when the implementation review found gaps.",
  check: ({ findings }) => findings?.length ? true : "No implementation issues were found.",
};

export const findingsApproved: Check<ReviewBeadOptions> = {
  name: "Findings approved",
  description: "Creates follow-up beads only after explicit operator approval.",
  check: ({ context, findings }) => findings?.length && context.metadata.get(FINDINGS_APPROVED) === true
    ? true
    : "Findings were not approved for creation.",
};

export function approveReviewFindingsAction(confirm: ConfirmFindings = confirmFindings): Action<ReviewBeadOptions> {
  return {
    name: "Approve findings",
    description: "Previews model findings and asks before creating follow-up bug beads.",
    async execute({ context, findings }) {
      if (!findings?.length) throw new Error("There are no findings to approve");
      console.log("\nReview findings:");
      for (const [index, finding] of findings.entries()) {
        console.log(`${index + 1}. ${finding.title}\n   ${finding.description}`);
      }
      const approved = await confirm(findings);
      context.metadata.set(FINDINGS_APPROVED, approved);
      if (!approved) console.log("Findings rejected; no follow-up beads will be created.");
    },
  };
}

export function createApproveFindingsStep(confirm: ConfirmFindings = confirmFindings): Step<ReviewBeadOptions> {
  return {
    name: "Approve findings",
    description: "Previews findings and requires approval before creating any bug beads.",
    preExecutionSwitch: findingsExist,
    action: approveReviewFindingsAction(confirm),
    next: "Create finding beads",
  };
}
export const approveFindingsStep = createApproveFindingsStep();

export const createFindingApprovalSwitch = findingsApproved;
