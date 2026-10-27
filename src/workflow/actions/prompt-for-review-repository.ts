import { input as inputPrompt } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

const inputSchema = z.object({
  repositoryPath: z.string().optional(),
  bead: z.object({ id: z.string(), title: z.string(), description: z.string(), acceptance_criteria: z.string().optional(), design: z.string().optional() }).optional(),
  findings: z.array(z.object({ title: z.string(), description: z.string() })).optional(),
});
const contextSchema = z.object({ reviewRepositoryPath: z.string().optional() });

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
