import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { closeFeatureBead } from "../../integrations/beads-cli.js";
import { BEAD_CLOSED } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().describe("Feature request associated with the workflow.").optional(),
  repositoryPath: z.string().describe("Local filesystem path to the repository containing the feature bead.").optional(),
  commitPaths: z.array(z.string().describe("Repository-relative path to include in the implementation commit.")).describe("Repository-relative paths to include in the implementation commit.").optional(),
}).describe("Optional workflow inputs for the feature bead close operation.");
const contextSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path to the repository.").optional(),
  beadId: z.string().describe("Beads issue identifier to close."),
}).describe("Repository and feature bead state for this action.");

export const closeBeadAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "close-feature-bead",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Close feature bead", summary: "Closes the feature issue.", description: "Closes the feature issue after its implementation commit succeeds, and safely recognizes an already-closed issue on recovery.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: ["bd"] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Close feature bead requires workflow runtime context");
    const repositoryPath = input.repositoryPath ?? context.repositoryPath;
    const { beadId } = context;
    if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
    if (!beadId) throw new Error("Cannot close feature bead: no issue ID is recorded");
    await closeFeatureBead(repositoryPath, beadId);
    runtime.workflowContext.metadata.set(BEAD_CLOSED, true);
    await checkpointWorkflowRun(runtime.workflowContext);
    return null;
  },
};
