import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { getDiskUsage, getSystemResources } from "../../integrations/system-resources.js";
export const SYSTEM_RESOURCES = "systemResources";
export const DISK_USAGE = "diskUsage";

export type DiskUsageOptions = { diskPath: string };
const emptySchema = z.object({}).describe("No input or context values are required.");
const diskInputSchema = z.object({
  diskPath: z.string().describe("Filesystem path whose disk capacity should be measured."),
}).describe("Input selecting the filesystem path for disk usage measurement.");
export const collectSystemResourcesAction: Action<object, typeof emptySchema, typeof emptySchema> = {
  id: "collect-system-resources",
  inputSchema: emptySchema,
  contextSchema: emptySchema,
  describe(): PluginEntryMetadata {
    return { title: "Collect system resources", summary: "Collects a system snapshot.", description: "Stores a read-only snapshot of host CPU, memory, load, and uptime in workflow metadata.", resultSchema: { type: "null" }, effects: ["read-only"], credentials: [], requiredTools: [] };
  },
  run(_input, _context, runtime) {
    if (!runtime) throw new Error("Collect system resources requires workflow runtime context");
    runtime.workflowContext.metadata.set(SYSTEM_RESOURCES, getSystemResources());
    return null;
  },
};

export const collectDiskUsageAction: Action<DiskUsageOptions, typeof diskInputSchema, typeof emptySchema> = {
  id: "collect-disk-usage",
  inputSchema: diskInputSchema,
  contextSchema: emptySchema,
  describe(): PluginEntryMetadata {
    return { title: "Collect disk usage", summary: "Measures disk capacity.", description: "Stores validated disk capacity information for the selected path in workflow metadata.", resultSchema: { type: "null" }, effects: ["read-only"], credentials: [], requiredTools: [] };
  },
  async run({ diskPath }, _context, runtime) {
    if (!runtime) throw new Error("Collect disk usage requires workflow runtime context");
    if (typeof diskPath !== "string" || !diskPath.trim()) throw new Error("Disk path is required");
    runtime.workflowContext.metadata.set(DISK_USAGE, await getDiskUsage(diskPath));
    return null;
  },
};
