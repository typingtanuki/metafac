import type { Step } from "../../types.js";
import { collectHostDiagnosticsAction } from "../../actions/host-diagnostics.js";

export const collectHostDiagnosticsStep: Step<object> = {
  name: "Collect host diagnostics",
  description: "Capture host resources and process names without process command-line arguments.",
  action: collectHostDiagnosticsAction,
};
