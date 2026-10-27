import { z } from "zod";
import { HOST_DIAGNOSTICS } from "../actions/host-diagnostics.js";
import { checkProcessCount } from "../../integrations/host-diagnostics.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

export type ProcessLimitOptions = { maximumProcesses: number };
const inputSchema = z.object({ maximumProcesses: z.number().describe("Maximum number of collected processes permitted.") }).describe("Threshold used to evaluate the collected process count.");
const contextSchema = z.object({
  [HOST_DIAGNOSTICS]: z.object({
    resources: z.object({
      hostname: z.string().describe("Name of the host where diagnostics were collected."),
      platform: z.string().describe("Operating-system platform identifier."),
      architecture: z.string().describe("CPU architecture identifier."),
      cpuCount: z.number().describe("Number of logical CPUs available."),
      totalMemoryBytes: z.number().describe("Total physical memory in bytes."),
      freeMemoryBytes: z.number().describe("Currently free physical memory in bytes."),
      uptimeSeconds: z.number().describe("Host uptime in seconds."),
      loadAverage: z.array(z.number().describe("Load average for a sampling interval.")).nullable().describe("Collected load averages, or null when unavailable."),
    }).describe("Host resource snapshot collected by the diagnostics action."),
    processes: z.array(z.object({ pid: z.number().describe("Operating-system process identifier."), name: z.string().describe("Process name reported by the host.") }).describe("One process from the collected process list.")).describe("Processes collected from the host."),
  }).describe("Diagnostics data produced by the host-diagnostics action."),
}).describe("Workflow context containing the host diagnostics snapshot.");

export const processCountCheck: Check<ProcessLimitOptions, typeof inputSchema, typeof contextSchema> = {
  id: "process-count-within-limit",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata("Process count is within limit", "Checks a collected process count without changing state.", "Evaluates the collected process count against the configured maximum."),
  evaluate({ maximumProcesses }, context) {
    return checkProcessCount(context[HOST_DIAGNOSTICS], maximumProcesses);
  },
};
