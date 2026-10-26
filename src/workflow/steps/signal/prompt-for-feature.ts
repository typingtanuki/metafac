import type { Step } from "../../types.js";
import { promptForFeatureAction } from "../../actions/prompt-for-feature.js";
import type { FactoryOptions } from "../types.js";

export const promptForFeatureStep: Step<FactoryOptions> = {
  name: "Enter feature request",
  description: "Collects the requested feature before performing any repository operation.",
  action: promptForFeatureAction,
  next: "Enter repository path",
};
