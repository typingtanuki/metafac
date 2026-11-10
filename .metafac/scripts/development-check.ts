import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createNodePackageManagerSteps } from "../../src/workflow/steps/code/node-package-manager.js";
import type { NodePackageManagerOptions, NodePackageManagerRuntime } from "../../src/integrations/node-package-manager.js";
import { runWorkflow } from "../../src/workflow/runner.js";
import type { Workflow } from "../../src/workflow/types.js";

export function createDevelopmentCheckWorkflow(runtime: NodePackageManagerRuntime = {}): Workflow<NodePackageManagerOptions> {
  const [testsStep, , lintStep] = createNodePackageManagerSteps("pnpm", runtime);
  if (!testsStep || !lintStep) throw new Error("Package-manager test and lint steps are required");

  return {
    name: "Development checks",
    description: "Run the test suite, then lint the project.",
    startStep: testsStep.name,
    steps: [{ ...testsStep, next: lintStep.name }, lintStep],
  };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const projectPath = fileURLToPath(new URL("../../", import.meta.url));
    await runWorkflow(createDevelopmentCheckWorkflow(), { projectPath }, { output: "silent" });
    console.log("Development checks passed (tests, lint).");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
