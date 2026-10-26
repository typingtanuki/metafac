import type { Step } from "../../types.js";
import { updateDocumentationAction } from "../../actions/update-documentation.js";
import type { FactoryOptions } from "../types.js";

export const updateDocumentationStep: Step<FactoryOptions> = {
  name: "Update documentation",
  description: "Reviews project documentation against the implemented project with Pi and makes required updates.",
  action: updateDocumentationAction,
  next: "Review code quality",
};
