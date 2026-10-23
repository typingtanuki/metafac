import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_ID } from "../metadata.js";
import { requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const closeBeadAction: Action<FactoryOptions> = {
  name: "Close feature bead",
  description: "Closes the feature issue after its implementation commit succeeds.",
  async execute(options) {
    const repositoryPath = requireRepositoryPath(options);
    const { metadata } = options;
    const id = metadata.get(BEAD_ID);
    if (typeof id !== "string") throw new Error("Cannot close feature bead: no issue ID is recorded");
    await execFileAsync("bd", [
      "-C", repositoryPath, "close", id, "--reason", "Implemented and committed by software factory",
    ]);
  },
};
