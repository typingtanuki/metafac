import { select } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { listClosedBeads, parseClosedBeads, readClosedBead } from "../../integrations/beads-cli.js";
import { BEAD_ID } from "../metadata.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

export { parseClosedBeads };

const inputSchema = z.object({
  repositoryPath: z.string().optional().describe("Optional path to the repository containing closed issues."),
  bead: z.object({
    id: z.string().describe("Identifier of the Beads issue."),
    title: z.string().describe("Title of the Beads issue."),
    description: z.string().describe("Description of the Beads issue."),
    acceptance_criteria: z.string().optional().describe("Optional acceptance criteria for the issue."),
    design: z.string().optional().describe("Optional design notes for the issue."),
  }).optional().describe("Optional Beads issue details supplied by the workflow."),
  findings: z.array(z.object({
    title: z.string().describe("Finding title."),
    description: z.string().describe("Evidence and explanation for the finding."),
  }).describe("A review finding.")).optional().describe("Optional existing review findings."),
}).describe("Inputs for choosing a closed Beads issue to review.");
const contextSchema = z.object({
  reviewRepositoryPath: z.string().optional().describe("Previously selected repository path for review."),
}).describe("Workflow context used to resolve the repository for issue selection.");
export const CLOSED_BEAD = "closedBead";

export const selectClosedBeadAction: Action<ReviewBeadOptions, typeof inputSchema, typeof contextSchema> = {
  id: "select-closed-bead",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Select closed bead", summary: "Selects a completed Beads issue.", description: "Lists closed beads in the selected repository and lets the user choose one to review.", resultSchema: { type: "null" }, effects: ["network-read", "local-execution"], credentials: [], requiredTools: ["bd"] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Select closed bead requires workflow runtime context");
    const reviewRepositoryPath = input.repositoryPath ?? context.reviewRepositoryPath;
    if (!reviewRepositoryPath?.trim()) throw new Error("Repository path is missing");
    const beads = await listClosedBeads(reviewRepositoryPath);
    if (!beads.length) throw new Error("No closed Beads issues with descriptions were found in this repository");
    const id = await select({
      message: "Choose a closed bead to review",
      choices: beads.map((bead) => ({ name: `${bead.id} — ${bead.title}`, value: bead.id })),
    });
    const bead = await readClosedBead(reviewRepositoryPath, id);
    if (!bead) throw new Error(`Selected Bead ${id} is no longer closed or could not be loaded`);
    runtime.workflowContext.metadata.set(BEAD_ID, bead.id);
    runtime.workflowContext.metadata.set(CLOSED_BEAD, bead);
    return null;
  },
};
