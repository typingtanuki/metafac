import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const cleanRepositoryCheck: Check<FactoryOptions> = {
  name: "Repository is clean",
  description: "Requires a valid Git repository with no staged, unstaged, or untracked changes.",
  async check({ repositoryPath }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    try {
      await execFileAsync("git", ["-C", repositoryPath, "rev-parse", "--show-toplevel"]);
      const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "status", "--porcelain"]);
      return stdout.trim() ? `Repository has uncommitted changes: ${repositoryPath}` : true;
    } catch (error) {
      return `Could not verify Git repository ${repositoryPath}: ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};
