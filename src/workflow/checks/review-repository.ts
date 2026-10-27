import { z } from "zod";
import { checkGitRepository } from "../../integrations/git-repository.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional() });
const contextSchema = z.object({});

export const reviewRepositoryCheck: Check<ReviewBeadOptions, typeof inputSchema, typeof contextSchema> = {
  id: "review-repository",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Repository is a Git checkout",
    "Requires a valid Git repository without requiring a clean working tree.",
    "Checks whether the repository is a valid Git checkout, allowing existing changes.",
  ),
  evaluate: ({ repositoryPath }) => checkGitRepository(repositoryPath ?? "", false),
};
