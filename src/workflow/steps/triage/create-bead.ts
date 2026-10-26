import type { Check, Step } from "../../types.js";
import { createBeadAction } from "../../actions/create-bead.js";
import { BEADS_ENABLED } from "../../metadata.js";
import type { FactoryOptions } from "../types.js";

const beadsEnabledSwitch: Check<FactoryOptions> = {
  name: "Beads enabled",
  description: "Runs issue creation only when the detection step recorded an enabled Beads workspace.",
  check: ({ context }) => context.metadata.get(BEADS_ENABLED) === true ? true : "Beads are not enabled.",
};

export const createBeadStep: Step<FactoryOptions> = {
  name: "Create feature bead",
  description: "Creates a Beads feature issue from the user's request when Beads is enabled.",
  next: "Develop feature",
  preExecutionSwitch: beadsEnabledSwitch,
  action: createBeadAction,
};
