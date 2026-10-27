import { z } from "zod";
import { checkGitRepository } from "../../integrations/git-repository.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional() });
const contextSchema = z.object({});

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
