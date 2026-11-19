import { createNodePackageManagerSteps } from "metafac/workflow/steps/code/node-package-manager";
import type { NodePackageManager, NodePackageManagerOptions } from "metafac/integrations/node-package-manager";
import type { Workflow } from "metafac/workflow/types";

/** Caller-owned Node package test/build/lint sequence; constructing it runs no command. */
export function createNodePackageManagerWorkflow(
  packageManager: NodePackageManager = "pnpm",
): Workflow<NodePackageManagerOptions> {
  const sourceSteps = createNodePackageManagerSteps(packageManager);
  const steps = sourceSteps.map((step, index) => ({
    ...step,
    next: sourceSteps[index + 1]?.name,
  }));
  const firstStep = steps[0];
  if (!firstStep) throw new Error("Node package manager validation steps are unavailable");
  return {
    name: "Validate Node project",
    description: "Run the selected package manager's test, build, and lint scripts.",
    startStep: firstStep.name,
    steps,
  };
}
