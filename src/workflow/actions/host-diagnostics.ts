import type { Action } from "../types.js";
import { getHostDiagnostics } from "../../integrations/host-diagnostics.js";
export const HOST_DIAGNOSTICS = "hostDiagnostics";

export type ProcessLimitOptions = { maximumProcesses: number };

export const collectHostDiagnosticsAction: Action<object> = {
  name: "Collect host diagnostics",
  description: "Stores a read-only host resource snapshot and process list in workflow metadata.",
  async execute({ context }) {
    context.metadata.set(HOST_DIAGNOSTICS, await getHostDiagnostics());
  },
};
