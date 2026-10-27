import { z } from "zod";
import type { Check, Step } from "../../types.js";
import { createBeadAction } from "../../actions/create-bead.js";
import { BEADS_ENABLED } from "../../metadata.js";
import { checkMetadata } from "../../checks/contract.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({}).describe("No step-specific inputs are required.");
const contextSchema = z.object({ [BEADS_ENABLED]: z.boolean().optional().describe("Whether detection found an enabled local Beads workspace.") }).describe("Detection metadata that controls whether Beads issue creation runs.");
const beadsEnabledSwitch: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "beads-enabled-switch",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Beads enabled",
    "Runs issue creation only when the detection step recorded an enabled Beads workspace.",
    "Checks whether Beads was detected as enabled for this workflow run.",
  ),
  evaluate: (_input, context) => context[BEADS_ENABLED] === true ? true : "Beads are not enabled.",
};

export const createBeadStep: Step<FactoryOptions> = {
  name: "Create feature bead",
  description: "Creates a Beads feature issue from the user's request when Beads is enabled.",
  next: "Develop feature",
  preExecutionSwitch: beadsEnabledSwitch,
  action: createBeadAction,
};
