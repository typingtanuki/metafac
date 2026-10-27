import { z } from "zod";
import { HOST_DIAGNOSTICS } from "../actions/host-diagnostics.js";
import { checkProcessCount } from "../../integrations/host-diagnostics.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

export type ProcessLimitOptions = { maximumProcesses: number };
const inputSchema = z.object({ maximumProcesses: z.number() });
const contextSchema = z.object({
  [HOST_DIAGNOSTICS]: z.object({
    resources: z.object({
      hostname: z.string(),
      platform: z.string(),
      architecture: z.string(),
      cpuCount: z.number(),
      totalMemoryBytes: z.number(),
      freeMemoryBytes: z.number(),
      uptimeSeconds: z.number(),
      loadAverage: z.array(z.number()).nullable(),
    }),
    processes: z.array(z.object({ pid: z.number(), name: z.string() })),
  }),
});

export const processCountCheck: Check<ProcessLimitOptions, typeof inputSchema, typeof contextSchema> = {
  id: "process-count-within-limit",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata("Process count is within limit", "Checks a collected process count without changing state.", "Evaluates the collected process count against the configured maximum."),
  evaluate({ maximumProcesses }, context) {
    return checkProcessCount(context[HOST_DIAGNOSTICS], maximumProcesses);
  },
};
