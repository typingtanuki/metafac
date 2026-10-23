import type { Action } from "../types.js";
import { BEADS_ENABLED } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

export const recordBeadsEnabledAction: Action<FactoryOptions> = {
  name: "Record Beads availability",
  description: "Stores that Beads is enabled so later workflow steps can use it.",
  execute({ metadata }) {
    metadata.set(BEADS_ENABLED, true);
  },
};
