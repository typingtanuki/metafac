import type { Step } from "../types.js";
import { cleanRepositoryCheck } from "../checks/clean-repository.js";
import type { FactoryOptions } from "./types.js";

export const cleanRepositoryStep: Step<FactoryOptions> = {
  name: "Check clean repository",
  description: "Stops the workflow unless the target path is a clean Git repository.",
  next: "Create feature bead",
  preExecutionGate: cleanRepositoryCheck,
};
