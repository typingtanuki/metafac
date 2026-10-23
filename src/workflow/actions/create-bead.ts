import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_ID } from "../metadata.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const createBeadAction: Action<FactoryOptions> = {
  name: "Create feature bead",
  description: "Creates a Beads feature issue containing the user's request and stores its ID.",
  async execute(options) {
    const prompt = requireFeaturePrompt(options);
    const repositoryPath = requireRepositoryPath(options);
    const { metadata } = options;
    const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
    const { stdout } = await execFileAsync("bd", [
      "-C", repositoryPath, "create", "--title", title, "--description", prompt, "--type", "feature", "--silent",
    ]);
    const id = stdout.trim();
    if (!id) throw new Error("Beads did not return the created issue ID");
    metadata.set(BEAD_ID, id);
  },
};
