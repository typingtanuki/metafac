import { featureWorkflow } from "./feature-workflow.js";
import { reviewWorkflow } from "./review-workflow.js";
import type { RegisteredWorkflow } from "./types.js";

export const availableWorkflows: RegisteredWorkflow[] = [featureWorkflow, reviewWorkflow];
