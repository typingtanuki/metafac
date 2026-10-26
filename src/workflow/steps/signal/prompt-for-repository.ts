import type { Step } from "../../types.js";
import { promptForRepositoryAction } from "../../actions/prompt-for-repository.js";
import type { FactoryOptions } from "../types.js";

export const promptForRepositoryStep: Step<FactoryOptions> = {
  name: "Enter repository path",
  description: "Collects the Git repository path after the feature request.",
  next: "Detect Beads",
  action: promptForRepositoryAction,
};
