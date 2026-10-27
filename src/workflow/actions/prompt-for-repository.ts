import { input as promptInput } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().describe("Additional instructions for choosing a repository.").optional(),
  repositoryPath: z.string().describe("Local filesystem path of the repository to use.").optional(),
  commitPaths: z.array(z.string().describe("Repository-relative path to include in the implementation commit.")).describe("Repository-relative paths to include in the implementation commit.").optional(),
}).describe("Optional inputs used to select and carry the workflow repository.");
const contextSchema = z.object({ repositoryPath: z.string().describe("Local filesystem path selected for the workflow.").optional() }).describe("Repository selection state carried between workflow actions.");
export const REPOSITORY_PATH = "repositoryPath";

export const promptForRepositoryAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "prompt-for-repository",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Ask for repository path", summary: "Collects a Git repository path.", description: "Prompts the user for the Git repository to change.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Ask for repository path requires workflow runtime context");
    const repositoryPath = input.repositoryPath ?? context.repositoryPath;
    const selectedPath = repositoryPath?.trim() || await promptInput({
      message: "Path to Git repository",
      validate: (value) => value.trim() ? true : "Enter a repository path.",
    });
    runtime.workflowContext.metadata.set(REPOSITORY_PATH, selectedPath);
    return null;
  },
};
