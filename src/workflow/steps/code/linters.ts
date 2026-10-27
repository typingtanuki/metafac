import { lintProjectAction } from "../../actions/linters.js";
import type { Step } from "../../types.js";
import type { LinterOptions } from "../../../integrations/linters.js";

export const lintProjectStep: Step<LinterOptions> = {
  name: "Lint project",
  description: "Runs a non-mutating lint check using the detected project tool.",
  action: lintProjectAction,
};
