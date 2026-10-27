import { input as promptInput } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ prompt: z.string().optional(), repositoryPath: z.string().optional(), commitPaths: z.array(z.string()).optional() });
const contextSchema = z.object({ repositoryPath: z.string().optional() });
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
