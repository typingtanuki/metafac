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
  repositoryPath: z.string().optional(),
  bead: z.object({ id: z.string(), title: z.string(), description: z.string(), acceptance_criteria: z.string().optional(), design: z.string().optional() }).optional(),
  findings: z.array(z.object({ title: z.string(), description: z.string() })).optional(),
});
const findingsContextSchema = z.object({ reviewFindings: z.array(z.object({ title: z.string(), description: z.string() })).optional() });
const findingsApprovedContextSchema = findingsContextSchema.extend({ findingsApproved: z.boolean().optional() });
const emptyContextSchema = z.object({});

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
