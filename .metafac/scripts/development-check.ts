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
  const workflow = createDevelopmentCheckWorkflow();
  const checks = new Map(workflow.steps.map((step, index) => [step.name, index === 0 ? "tests" : "lint"] as const));
  const reported = new Set<string>();
  try {
    const projectPath = fileURLToPath(new URL("../../", import.meta.url));
    await runWorkflow(workflow, { projectPath }, {
      output: "silent",
      onEvent(event) {
        const check = "stepName" in event ? checks.get(event.stepName) : undefined;
        if (!check) return;
        if (event.type === "step.completed") {
          reported.add(check);
          console.log(`${event.status === "skipped" ? "NOT RUN" : "PASS"}: ${check}`);
        } else if (event.type === "step.failed" || event.type === "step.cancelled") {
          reported.add(check);
          console.log(`FAIL: ${check}${event.type === "step.cancelled" ? " (cancelled)" : ""}`);
        }
      },
    });
    console.log("Development checks passed.");
  } catch (error) {
    for (const check of ["tests", "lint"]) {
      if (!reported.has(check)) console.log(`NOT RUN: ${check}`);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
