import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";
import { checkGitRepository } from "../../integrations/git-repository.js";

export const cleanRepositoryCheck: Check<FactoryOptions> = {
  name: "Repository is clean",
  description: "Requires a valid Git repository with no staged, unstaged, or untracked changes.",
  check: ({ repositoryPath }) => checkGitRepository(repositoryPath ?? "", true),
};
