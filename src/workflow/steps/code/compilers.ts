import { compileProjectAction } from "../../actions/compilers.js";
import type { Step } from "../../types.js";
import type { CompilerOptions } from "../../../integrations/compilers.js";

export const compileProjectStep: Step<CompilerOptions> = {
  name: "Compile project",
  description: "Builds the project with the compiler selected from its configuration.",
  action: compileProjectAction,
};
