import { z } from "zod";
import type { Action } from "../types.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import { getHostDiagnostics } from "../../integrations/host-diagnostics.js";
export const HOST_DIAGNOSTICS = "hostDiagnostics";

export type ProcessLimitOptions = { maximumProcesses: number };

const emptySchema = z.object({}).describe("No input fields are required to collect host diagnostics.");

export const collectHostDiagnosticsAction: Action<object, typeof emptySchema, typeof emptySchema> = {
  id: "collect-host-diagnostics",
  inputSchema: emptySchema,
  contextSchema: z.object({}).describe("No workflow context fields are required to collect host diagnostics."),
  describe(): PluginEntryMetadata {
    return {
      title: "Collect host diagnostics",
      summary: "Collects a read-only host snapshot.",
      description: "Stores a read-only host resource snapshot and process list in workflow metadata.",
      resultSchema: { type: "null" },
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
    };
  },
  async run(_input, _context, runtime) {
    if (!runtime) throw new Error("Collect host diagnostics requires workflow runtime context");
    runtime.workflowContext.metadata.set(HOST_DIAGNOSTICS, await getHostDiagnostics());
    return null;
  },
};
