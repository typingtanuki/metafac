import type { Step } from "../../types.js";
import { updateDocumentationAction } from "../../actions/update-documentation.js";
import type { FactoryOptions } from "../types.js";

export const updateDocumentationStep: Step<FactoryOptions> = {
  name: "Update documentation",
  description: "Reviews code changes and existing docs with Pi and makes any required documentation updates.",
  action: updateDocumentationAction,
  next: "Review code quality",
};
