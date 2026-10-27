import { createProjectValidationAction } from "../../actions/project-validation.js";
import { projectValidationRetryLimitCheck, projectValidationsPassedCheck } from "../../checks/project-validation.js";
import type { ProjectValidationPolicy, ProjectValidationRuntime } from "../../../integrations/project-validation.js";
import type { Step } from "../../types.js";

type ProjectPath = { repositoryPath: string };

export function createProjectValidationStep(runtime: ProjectValidationRuntime = {}, policy: ProjectValidationPolicy = {}): Step<ProjectPath> {
  return {
    name: "Validate project",
    description: "Runs detected build, lint, unit-test, and configured security, container, or Lighthouse checks before review and commit.",
    action: createProjectValidationAction(runtime, policy),
    postExecutionGate: projectValidationRetryLimitCheck,
    next: { check: projectValidationsPassedCheck, onPass: "Commit feature", onFailure: "Develop feature" },
  };
}
export const projectValidationStep = createProjectValidationStep();
