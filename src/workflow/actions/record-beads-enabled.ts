import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { BEADS_ENABLED } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().optional().describe("Optional feature prompt associated with this workflow."),
  repositoryPath: z.string().optional().describe("Optional path to the workflow repository."),
  commitPaths: z.array(z.string().describe("A path to include in the commit.")).optional().describe("Optional paths selected for committing."),
}).describe("Optional workflow details accepted when recording Beads availability.");
const emptySchema = z.object({}).describe("No workflow context values are required.");

export const recordBeadsEnabledAction: Action<FactoryOptions, typeof inputSchema, typeof emptySchema> = {
  id: "record-beads-enabled",
  inputSchema,
  contextSchema: emptySchema,
  describe(): PluginEntryMetadata {
    return { title: "Record Beads availability", summary: "Records Beads availability.", description: "Stores that Beads is enabled so later workflow steps can use it.", resultSchema: { type: "null" }, effects: ["local-write"], credentials: [], requiredTools: [] };
  },
  run(_input, _context, runtime) {
    if (!runtime) throw new Error("Record Beads availability requires workflow runtime context");
    runtime.workflowContext.metadata.set(BEADS_ENABLED, true);
    return null;
  },
};
