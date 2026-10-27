import { z } from "zod";
import { DISK_USAGE } from "../actions/system-resources.js";
import { checkMinimumAvailableDiskSpace } from "../../integrations/system-resources.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

export type DiskCapacityOptions = { minimumAvailableBytes: number };
const inputSchema = z.object({ minimumAvailableBytes: z.number().describe("Minimum free disk capacity required, in bytes.") }).describe("Required free-space threshold for the target filesystem.");
const contextSchema = z.object({ [DISK_USAGE]: z.object({
  path: z.string().describe("Filesystem path whose capacity was measured."),
  totalBytes: z.number().describe("Total filesystem capacity in bytes."),
  usedBytes: z.number().describe("Used filesystem capacity in bytes."),
  availableBytes: z.number().describe("Available filesystem capacity in bytes."),
  capacityPercent: z.number().describe("Percentage of filesystem capacity currently used."),
}).describe("Disk usage snapshot collected by the system-resources action.") }).describe("Workflow context containing the collected disk usage.");

export const minimumAvailableDiskCheck: Check<DiskCapacityOptions, typeof inputSchema, typeof contextSchema> = {
  id: "minimum-available-disk-space",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata("Minimum available disk space", "Checks the collected disk snapshot against the required available bytes without changing state.", "Evaluates collected available disk space against the configured minimum."),
  evaluate({ minimumAvailableBytes }, context) {
    return checkMinimumAvailableDiskSpace(context[DISK_USAGE], minimumAvailableBytes);
  },
};
