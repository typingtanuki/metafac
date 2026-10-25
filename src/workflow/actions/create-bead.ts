import { createHash } from "node:crypto";
import type { Action } from "../types.js";
import { createOrRecoverFeatureBead } from "../../integrations/beads-cli.js";
import { BEAD_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

export const createBeadAction: Action<FactoryOptions> = {
  name: "Create feature bead",
  description: "Creates or recovers the matching open Beads feature issue and stores its ID.",
  async execute(options) {
    const prompt = requireFeaturePrompt(options);
    const repositoryPath = requireRepositoryPath(options);
    const metadata = options.context.metadata;
    // shortcut: exact prompts and sequential lookup dedupe retries; use a Beads-side atomic key if parallel runs are introduced.
    const externalRef = `software-factory-feature:${createHash("sha256").update(prompt).digest("hex")}`;
    const result = await createOrRecoverFeatureBead(repositoryPath, prompt, externalRef);
    metadata.set(BEAD_ID, result.id);
    await checkpointWorkflowRun(options.context);
    if (result.reused) console.log(`Reusing matching feature bead ${result.id}`);
  },
};
