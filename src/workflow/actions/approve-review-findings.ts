import { confirm } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action, Check, Step } from "../types.js";
import { FINDINGS_APPROVED } from "../metadata.js";
import type { ReviewBeadOptions, ReviewFinding } from "../review-bead-types.js";

export type ConfirmFindings = (findings: ReviewFinding[]) => Promise<boolean>;
const confirmFindings: ConfirmFindings = async (findings) => confirm({
  message: `Create ${findings.length} follow-up bug bead${findings.length === 1 ? "" : "s"}?`,
  default: false,
});

const inputSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path to the repository for creating follow-up beads.").optional(),
  bead: z.object({
    id: z.string().describe("Identifier of the reviewed Beads issue."),
    title: z.string().describe("Title of the reviewed Beads issue."),
    description: z.string().describe("Description of the reviewed Beads issue."),
    acceptance_criteria: z.string().describe("Acceptance criteria recorded on the reviewed Beads issue.").optional(),
    design: z.string().describe("Design details recorded on the reviewed Beads issue.").optional(),
  }).describe("Reviewed Beads issue associated with these findings.").optional(),
  findings: z.array(z.object({
    title: z.string().describe("Title of a review finding."),
    description: z.string().describe("Details of a review finding."),
  }).describe("Review finding to approve or create.")).describe("Findings supplied directly to this action.").optional(),
}).describe("Optional inputs identifying the repository, reviewed bead, and findings.");
const findingsContextSchema = z.object({
  reviewFindings: z.array(z.object({
    title: z.string().describe("Title of a review finding."),
    description: z.string().describe("Details of a review finding."),
  }).describe("Review finding discovered by review.")).describe("Findings carried from the review action.").optional(),
}).describe("Review findings available in workflow context.");
const findingsApprovedContextSchema = findingsContextSchema.extend({ findingsApproved: z.boolean().describe("Whether the operator approved creating follow-up beads.").optional() }).describe("Review findings and the operator's approval state.");
const emptyContextSchema = z.object({}).describe("No workflow context fields are required.");

export const findingsExist: Check<ReviewBeadOptions, typeof inputSchema, typeof findingsContextSchema> = {
  id: "findings-exist",
  inputSchema,
  contextSchema: findingsContextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Review found issues", summary: "Checks whether review found issues.", description: "Only requests approval when the implementation review found gaps.", resultSchema: { oneOf: [{ const: true }, { type: "string", minLength: 1 }] }, effects: ["read-only"], credentials: [], requiredTools: [] };
  },
  evaluate({ findings }, context) {
    return (findings ?? context.reviewFindings)?.length ? true : "No implementation issues were found.";
  },
};

export const findingsApproved: Check<ReviewBeadOptions, typeof inputSchema, typeof findingsApprovedContextSchema> = {
  id: "findings-approved",
  inputSchema,
  contextSchema: findingsApprovedContextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Findings approved", summary: "Checks operator approval.", description: "Creates follow-up beads only after explicit operator approval.", resultSchema: { oneOf: [{ const: true }, { type: "string", minLength: 1 }] }, effects: ["read-only"], credentials: [], requiredTools: [] };
  },
  evaluate({ findings }, context) {
    return (findings ?? context.reviewFindings)?.length && context.findingsApproved === true
      ? true
      : "Findings were not approved for creation.";
  },
};

export function approveReviewFindingsAction(confirm: ConfirmFindings = confirmFindings): Action<ReviewBeadOptions, typeof inputSchema, typeof findingsContextSchema> {
  return {
    id: "approve-review-findings",
    inputSchema,
    contextSchema: findingsContextSchema,
    describe(): PluginEntryMetadata {
      return { title: "Approve findings", summary: "Requests operator approval for review findings.", description: "Previews model findings and asks before creating follow-up bug beads.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
    },
    async run({ findings: inputFindings }, { reviewFindings }, runtime) {
      const findings = inputFindings ?? reviewFindings;
      if (!findings?.length) throw new Error("There are no findings to approve");
      if (!runtime) throw new Error("Approve findings requires workflow runtime context");
      for (const [index, finding] of findings.entries()) {
        console.log(`${index + 1}. ${finding.title}\n   ${finding.description}`);
      }
      const approved = await confirm(findings);
      runtime.workflowContext.metadata.set(FINDINGS_APPROVED, approved);
      if (!approved) console.log("Findings rejected; no follow-up beads will be created.");
      return null;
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
