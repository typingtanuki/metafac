import type { Check } from "../types.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";
import { checkGitRepository } from "../../integrations/git-repository.js";

export const reviewRepositoryCheck: Check<ReviewBeadOptions> = {
  name: "Repository is a Git checkout",
  description: "Requires a valid Git repository without requiring a clean working tree.",
  check: ({ repositoryPath }) => checkGitRepository(repositoryPath ?? "", false),
};
