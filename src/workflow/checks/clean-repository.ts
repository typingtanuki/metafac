import { z } from "zod";
import { checkGitRepository } from "../../integrations/git-repository.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Repository directory whose Git working tree is checked.") }).describe("Optional target repository for the clean-working-tree check.");
const contextSchema = z.object({}).describe("No prior workflow context is needed for this check.");

export const cleanRepositoryCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "clean-repository",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Repository is clean",
    "Requires a valid Git repository with no staged, unstaged, or untracked changes.",
    "Checks whether the repository is a valid Git repository with no staged, unstaged, or untracked changes.",
  ),
  evaluate: ({ repositoryPath }) => checkGitRepository(repositoryPath ?? "", true),
};
