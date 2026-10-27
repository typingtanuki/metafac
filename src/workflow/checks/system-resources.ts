import type { Check } from "../types.js";
import { DISK_USAGE } from "../actions/system-resources.js";
import { checkMinimumAvailableDiskSpace } from "../../integrations/system-resources.js";

export type DiskCapacityOptions = { minimumAvailableBytes: number };

export const minimumAvailableDiskCheck: Check<DiskCapacityOptions> = {
  name: "Minimum available disk space",
  description: "Checks the collected disk snapshot against the required available bytes without changing state.",
  check({ context, minimumAvailableBytes }) {
    return checkMinimumAvailableDiskSpace(context.metadata.get(DISK_USAGE), minimumAvailableBytes!);
  },
};
