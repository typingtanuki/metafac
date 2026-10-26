import { javaGradleWorkflow, jestWorkflow, kmpGradleWorkflow, kotlinGradleWorkflow, npmWorkflow, pnpmWorkflow } from "./technology-workflows.js";
import { reviewWorkflow } from "./review-workflow.js";
import type { RegisteredWorkflow } from "./types.js";

export const availableWorkflows: RegisteredWorkflow[] = [javaGradleWorkflow, pnpmWorkflow, npmWorkflow, jestWorkflow, kotlinGradleWorkflow, kmpGradleWorkflow, reviewWorkflow];
