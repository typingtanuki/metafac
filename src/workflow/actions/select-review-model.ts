import type { Action } from "../types.js";
import { PI_MODEL } from "../metadata.js";
import type { ReviewBeadOptions } from "../review-bead-types.js";
import { selectPiModel } from "./implement-feature.js";

export const selectReviewModelAction: Action<ReviewBeadOptions> = {
  name: "Select review model",
  description: "Selects one pi model for the implementation review.",
  async execute({ context }) {
    context.metadata.set(PI_MODEL, await selectPiModel());
  },
};
