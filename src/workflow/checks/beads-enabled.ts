import { z } from "zod";
import { hasBeadsWorkspace } from "../../integrations/beads-cli.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Repository directory to inspect for its Beads workspace.") }).describe("Optional target repository used to check Beads availability.");
const contextSchema = z.object({}).describe("No prior workflow context is needed for this check.");

export const beadsEnabledCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "beads-enabled",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Beads workspace available",
    "Checks whether the target repository has an active Beads workspace.",
    "Checks whether the target repository has an active Beads workspace; reports unavailable or uncheckable workspaces as a failure reason.",
    ["local-execution", "local-write"],
  ),
  async evaluate({ repositoryPath }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    try { return await hasBeadsWorkspace(repositoryPath) ? true : "No Beads workspace is configured."; }
    catch (error) { return `Could not check Beads support: ${error instanceof Error ? error.message : String(error)}`; }
  },
};
