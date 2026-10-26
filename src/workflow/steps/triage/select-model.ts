import type { Step } from "../../types.js";
import { selectModelAction } from "../../actions/select-model.js";
import type { ModelRole } from "../../metadata.js";

export function selectModelStep<T extends object>(identifier: ModelRole, next: string): Step<T> {
  return {
    name: `Select ${identifier} model`,
    description: `Selects the pi model for ${identifier} work.`,
    action: selectModelAction<T>(identifier),
    next,
  };
}
