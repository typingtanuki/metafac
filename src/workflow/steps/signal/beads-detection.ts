import type { Step } from "../../types.js";
import { beadsEnabledCheck } from "../../checks/beads-enabled.js";
import { recordBeadsEnabledAction } from "../../actions/record-beads-enabled.js";
import type { FactoryOptions } from "../types.js";

export const beadsDetectionStep: Step<FactoryOptions> = {
  name: "Detect Beads",
  description: "Detects whether the target repository has Beads and records availability for later steps.",
  next: "Detect task tracker",
  preExecutionSwitch: beadsEnabledCheck,
  action: recordBeadsEnabledAction,
};
