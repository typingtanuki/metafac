import { input } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().describe("Feature request text supplied by the user.").optional(),
  repositoryPath: z.string().describe("Local filesystem path of the repository to modify.").optional(),
  commitPaths: z.array(z.string().describe("Repository-relative path to include in the implementation commit.")).describe("Repository-relative paths to include in the implementation commit.").optional(),
}).describe("Optional inputs used to collect and carry the feature request.");
const contextSchema = z.object({ featurePrompt: z.string().describe("Feature request collected for this workflow.").optional() }).describe("Feature request state carried between workflow actions.");
export const FEATURE_PROMPT = "featurePrompt";

export const promptForFeatureAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "prompt-for-feature",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Ask for feature request", summary: "Collects the feature request.", description: "Prompts the user to describe the feature to implement.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ prompt: inputPrompt }, context, runtime) {
    if (!runtime) throw new Error("Ask for feature request requires workflow runtime context");
    const prompt = inputPrompt?.trim() || context.featurePrompt?.trim() || await input({
      message: "Feature prompt",
      validate: (value) => value.trim() ? true : "Enter a feature request.",
    });
    runtime.workflowContext.metadata.set(FEATURE_PROMPT, prompt);
    return null;
  },
};
