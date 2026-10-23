import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const beadsEnabledCheck: Check<FactoryOptions> = {
  name: "Beads workspace available",
  description: "Checks whether the target repository has an active Beads workspace.",
  async check({ repositoryPath }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    try {
      await execFileAsync("bd", ["-C", repositoryPath, "where", "--json"]);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
      if (`${message}\n${stderr}`.includes("no beads project found")) return "No Beads workspace is configured.";
      return `Could not check Beads support: ${message}`;
    }
  },
};
