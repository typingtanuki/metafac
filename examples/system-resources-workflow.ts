import type { Workflow } from "../src/workflow/types.js";
import { collectDiskUsageAction, collectSystemResourcesAction, type DiskUsageOptions } from "../src/workflow/actions/system-resources.js";
import { minimumAvailableDiskCheck, type DiskCapacityOptions } from "../src/workflow/checks/system-resources.js";

type Options = DiskUsageOptions & DiskCapacityOptions;

export const systemResourcesWorkflow: Workflow<Options> = {
  name: "Inspect system resources and disk space",
  description: "Collects a read-only host snapshot and verifies available space on a selected path.",
  startStep: "Collect host resources",
  steps: [
    {
      name: "Collect host resources",
      description: "Capture CPU, memory, load, and uptime.",
      action: collectSystemResourcesAction,
      next: "Collect disk usage",
    },
    {
      name: "Collect disk usage",
      description: "Capture capacity for diskPath.",
      action: collectDiskUsageAction,
      next: "Check available space",
    },
    {
      name: "Check available space",
      description: "Fail if the filesystem has less than the requested available space.",
      preExecutionGate: minimumAvailableDiskCheck,
    },
  ],
};
