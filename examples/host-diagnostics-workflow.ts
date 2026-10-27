import type { Workflow } from "../src/workflow/types.js";
import { collectHostDiagnosticsAction, type ProcessLimitOptions } from "../src/workflow/actions/host-diagnostics.js";
import { processCountCheck } from "../src/workflow/checks/host-diagnostics.js";

export const hostDiagnosticsWorkflow: Workflow<ProcessLimitOptions> = {
  name: "Inspect host processes",
  description: "Collects read-only host diagnostics and checks the process count.",
  startStep: "Collect host diagnostics",
  steps: [
    {
      name: "Collect host diagnostics",
      description: "Capture CPU, memory, uptime, and process names without command-line arguments.",
      action: collectHostDiagnosticsAction,
      next: "Check process count",
    },
    {
      name: "Check process count",
      description: "Fail if the host has more processes than the configured maximum.",
      preExecutionGate: processCountCheck,
    },
  ],
};
