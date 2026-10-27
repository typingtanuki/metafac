import type { Step } from "../../types.js";
import { collectDiskUsageAction, type DiskUsageOptions, collectSystemResourcesAction } from "../../actions/system-resources.js";

export const collectSystemResourcesStep: Step<object> = {
  name: "Collect system resources",
  description: "Captures host CPU, memory, load, and uptime information.",
  action: collectSystemResourcesAction,
};

export const collectDiskUsageStep: Step<DiskUsageOptions> = {
  name: "Collect disk usage",
  description: "Captures filesystem usage for a path.",
  action: collectDiskUsageAction,
};
