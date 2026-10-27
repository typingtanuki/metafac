import { z } from "zod";
import type { Check, Step } from "../../types.js";
import { closeBeadAction } from "../../actions/close-bead.js";
import { BEAD_ID, BEADS_ENABLED } from "../../metadata.js";
import { checkMetadata } from "../../checks/contract.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({});
const contextSchema = z.object({ [BEADS_ENABLED]: z.boolean().optional(), [BEAD_ID]: z.string().optional() });
const beadCreatedSwitch: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "bead-created-switch",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Bead created",
    "Runs issue closure only if this workflow created an issue in an enabled Beads workspace.",
    "Checks that this workflow created a Beads issue in an enabled workspace.",
  ),
  evaluate: (_input, context) => context[BEADS_ENABLED] === true && typeof context[BEAD_ID] === "string"
    ? true
    : "No Beads issue was created.",
};

export const closeBeadStep: Step<FactoryOptions> = {
  name: "Close feature bead",
  description: "Closes the created issue after the implementation commit succeeds.",
  preExecutionSwitch: beadCreatedSwitch,
  action: closeBeadAction,
};
