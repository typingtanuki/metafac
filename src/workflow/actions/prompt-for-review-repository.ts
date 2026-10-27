import { input as inputPrompt } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

const inputSchema = z.object({
  repositoryPath: z.string().optional().describe("Optional path to the repository being reviewed."),
  bead: z.object({
    id: z.string().describe("Identifier of the Beads issue."),
    title: z.string().describe("Title of the Beads issue."),
    description: z.string().describe("Description of the Beads issue."),
    acceptance_criteria: z.string().optional().describe("Optional acceptance criteria for the issue."),
    design: z.string().optional().describe("Optional design notes for the issue."),
  }).optional().describe("Optional Beads issue details to review."),
  findings: z.array(z.object({
    title: z.string().describe("Finding title."),
    description: z.string().describe("Evidence and explanation for the finding."),
  }).describe("A review finding.")).optional().describe("Optional review findings."),
}).describe("Inputs for selecting the repository to review.");
const contextSchema = z.object({
  reviewRepositoryPath: z.string().optional().describe("Previously selected repository path for review."),
}).describe("Workflow context used to resolve the review repository.");

export const promptForReviewRepositoryAction: Action<ReviewBeadOptions, typeof inputSchema, typeof contextSchema> = {
  id: "prompt-for-review-repository",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Ask for repository path", summary: "Collects a repository for review.", description: "Prompts for the repository whose implementation will be reviewed.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Ask for review repository requires workflow runtime context");
    const repositoryPath = input.repositoryPath ?? context.reviewRepositoryPath;
    const selectedPath = repositoryPath?.trim() || await inputPrompt({
      message: "Path to Git repository",
      validate: (value) => value.trim() ? true : "Enter a repository path.",
    });
    runtime.workflowContext.metadata.set("reviewRepositoryPath", selectedPath);
    return null;
  },
};
