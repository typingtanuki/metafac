import type { Check } from "../types.js";
import { HOST_DIAGNOSTICS } from "../actions/host-diagnostics.js";
import { checkProcessCount } from "../../integrations/host-diagnostics.js";

export type ProcessLimitOptions = { maximumProcesses: number };

export const processCountCheck: Check<ProcessLimitOptions> = {
  name: "Process count is within limit",
  description: "Checks a collected process count without changing state.",
  check({ context, maximumProcesses }) {
    return checkProcessCount(context.metadata.get(HOST_DIAGNOSTICS), maximumProcesses!);
  },
};
