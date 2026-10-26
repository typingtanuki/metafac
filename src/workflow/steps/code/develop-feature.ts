import type { Step } from "../../types.js";
import { developFeatureAction } from "../../actions/develop-feature.js";
import type { FactoryOptions } from "../types.js";

export const developFeatureStep: Step<FactoryOptions> = {
  name: "Develop feature",
  description: "Implements the original request with all reviewer feedback accumulated so far.",
  action: developFeatureAction,
  next: "Update documentation",
};
