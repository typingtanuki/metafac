import type { Step } from "../types.js";
import { developFeatureAction } from "../actions/develop-feature.js";
import type { FactoryOptions } from "./types.js";

export const developFeatureStep: Step<FactoryOptions> = {
  name: "Develop feature",
  description: "Implements and reviews the requested feature with the selected pi model.",
  dependsOn: ["Create feature bead"],
  action: developFeatureAction,
};
