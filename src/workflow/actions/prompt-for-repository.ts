import { input } from "@inquirer/prompts";
import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

export const promptForRepositoryAction: Action<FactoryOptions> = {
  name: "Ask for repository path",
  description: "Prompts the user for the Git repository to change.",
  async execute(options) {
    if (options.repositoryPath?.trim()) return;
    options.repositoryPath = await input({
      message: "Path to Git repository",
      validate: (value) => value.trim() ? true : "Enter a repository path.",
    });
  },
};
