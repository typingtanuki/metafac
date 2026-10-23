import { input } from "@inquirer/prompts";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

export const promptForFeatureAction: Action<FactoryOptions> = {
  name: "Ask for feature request",
  description: "Prompts the user to describe the feature to implement.",
  async execute(options) {
    options.prompt = await input({
      message: "Feature prompt",
      validate: (value) => value.trim() ? true : "Enter a feature request.",
    });
  },
};
