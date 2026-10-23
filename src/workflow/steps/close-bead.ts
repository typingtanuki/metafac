import type { Check, Step } from "../types.js";
import { closeBeadAction } from "../actions/close-bead.js";
import { BEAD_ID, BEADS_ENABLED } from "../metadata.js";
import type { FactoryOptions } from "./types.js";

const beadCreatedSwitch: Check<FactoryOptions> = {
  name: "Bead created",
  description: "Runs issue closure only if this workflow created an issue in an enabled Beads workspace.",
  check: ({ metadata }) => metadata.get(BEADS_ENABLED) === true && typeof metadata.get(BEAD_ID) === "string"
    ? true
    : "No Beads issue was created.",
};

export const closeBeadStep: Step<FactoryOptions> = {
  name: "Close feature bead",
  description: "Closes the created issue after the implementation commit succeeds.",
  dependsOn: ["Commit feature"],
  preExecutionSwitch: beadCreatedSwitch,
  action: closeBeadAction,
};
