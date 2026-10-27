import { z } from "zod";
import { DISK_USAGE } from "../actions/system-resources.js";
import { checkMinimumAvailableDiskSpace } from "../../integrations/system-resources.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

export type DiskCapacityOptions = { minimumAvailableBytes: number };
const inputSchema = z.object({ minimumAvailableBytes: z.number() });
const contextSchema = z.object({ [DISK_USAGE]: z.object({
  path: z.string(),
  totalBytes: z.number(),
  usedBytes: z.number(),
  availableBytes: z.number(),
  capacityPercent: z.number(),
}) });

export const minimumAvailableDiskCheck: Check<DiskCapacityOptions, typeof inputSchema, typeof contextSchema> = {
  id: "minimum-available-disk-space",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata("Minimum available disk space", "Checks the collected disk snapshot against the required available bytes without changing state.", "Evaluates collected available disk space against the configured minimum."),
  evaluate({ minimumAvailableBytes }, context) {
    return checkMinimumAvailableDiskSpace(context[DISK_USAGE], minimumAvailableBytes);
  },
};
