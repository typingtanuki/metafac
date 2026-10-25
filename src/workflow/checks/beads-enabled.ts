import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";
import { hasBeadsWorkspace } from "../../integrations/beads-cli.js";

export const beadsEnabledCheck: Check<FactoryOptions> = {
  name: "Beads workspace available",
  description: "Checks whether the target repository has an active Beads workspace.",
  async check({ repositoryPath }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    try { return await hasBeadsWorkspace(repositoryPath) ? true : "No Beads workspace is configured."; }
    catch (error) { return `Could not check Beads support: ${error instanceof Error ? error.message : String(error)}`; }
  },
};
