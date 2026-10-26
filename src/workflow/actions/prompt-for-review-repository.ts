import { input } from "@inquirer/prompts";
import type { Action } from "../types.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

export const promptForReviewRepositoryAction: Action<ReviewBeadOptions> = {
  name: "Ask for repository path",
  description: "Prompts for the repository whose implementation will be reviewed.",
  async execute(options) {
    if (options.repositoryPath?.trim()) return;
    options.repositoryPath = await input({
      message: "Path to Git repository",
      validate: (value) => value.trim() ? true : "Enter a repository path.",
    });
  },
};
