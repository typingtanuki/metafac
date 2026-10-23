import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Check } from "../types.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";

const execFileAsync = promisify(execFile);

export const reviewRepositoryCheck: Check<ReviewBeadOptions> = {
  name: "Repository is a Git checkout",
  description: "Requires a valid Git repository without requiring a clean working tree.",
  async check({ repositoryPath }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    try {
      await execFileAsync("git", ["-C", repositoryPath, "rev-parse", "--show-toplevel"]);
      return true;
    } catch (error) {
      return `Could not verify Git repository ${repositoryPath}: ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};
