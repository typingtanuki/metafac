import type { Action } from "../types.js";
import { closeFeatureBead } from "../../integrations/beads-cli.js";
import { BEAD_CLOSED, BEAD_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

export const closeBeadAction: Action<FactoryOptions> = {
  name: "Close feature bead",
  description: "Closes the feature issue after its implementation commit succeeds, and safely recognizes an already-closed issue on recovery.",
  async execute(options) {
    const repositoryPath = requireRepositoryPath(options);
    const metadata = options.context.metadata;
    const id = metadata.get(BEAD_ID);
    if (typeof id !== "string") throw new Error("Cannot close feature bead: no issue ID is recorded");
    await closeFeatureBead(repositoryPath, id);
    metadata.set(BEAD_CLOSED, true);
    await checkpointWorkflowRun(options.context);
  },
};
