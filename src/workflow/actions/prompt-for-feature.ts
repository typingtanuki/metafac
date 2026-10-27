import { input } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ prompt: z.string().optional(), repositoryPath: z.string().optional(), commitPaths: z.array(z.string()).optional() });
const contextSchema = z.object({ featurePrompt: z.string().optional() });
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
