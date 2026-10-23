import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_CLOSED, BEAD_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const closeBeadAction: Action<FactoryOptions> = {
  name: "Close feature bead",
  description: "Closes the feature issue after its implementation commit succeeds, and safely recognizes an already-closed issue on recovery.",
  async execute(options) {
    const repositoryPath = requireRepositoryPath(options);
    const metadata = options.context.metadata;
    const id = metadata.get(BEAD_ID);
    if (typeof id !== "string") throw new Error("Cannot close feature bead: no issue ID is recorded");
    const { stdout } = await execFileAsync("bd", ["-C", repositoryPath, "show", id, "--json"]);
    const result: unknown = JSON.parse(stdout);
    const issues = Array.isArray(result) ? result : [result];
    if (issues.length !== 1 || !issues[0] || issues[0].id !== id || typeof issues[0].status !== "string") {
      throw new Error(`Cannot recover feature bead ${id}: Beads returned invalid issue data`);
    }
    if (issues[0].status !== "closed") {
      await execFileAsync("bd", [
        "-C", repositoryPath, "close", id, "--reason", "Implemented and committed by software factory",
      ]);
    }
    metadata.set(BEAD_CLOSED, true);
    await checkpointWorkflowRun(options.context);
  },
};
