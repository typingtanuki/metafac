import type { Action } from "../types.js";
import { getDiskUsage, getSystemResources } from "../../integrations/system-resources.js";
export const SYSTEM_RESOURCES = "systemResources";
export const DISK_USAGE = "diskUsage";

export type DiskUsageOptions = { diskPath: string };

export const collectSystemResourcesAction: Action<object> = {
  name: "Collect system resources",
  description: "Stores a read-only snapshot of host CPU, memory, load, and uptime in workflow metadata.",
  execute({ context }) {
    context.metadata.set(SYSTEM_RESOURCES, getSystemResources());
  },
};

export const collectDiskUsageAction: Action<DiskUsageOptions> = {
  name: "Collect disk usage",
  description: "Stores validated disk capacity information for the selected path in workflow metadata.",
  async execute({ context, diskPath }) {
    if (typeof diskPath !== "string" || !diskPath.trim()) throw new Error("Disk path is required");
    context.metadata.set(DISK_USAGE, await getDiskUsage(diskPath));
  },
};
