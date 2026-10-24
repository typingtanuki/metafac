import type { Workflow } from "./types.js";
import { BEADS_ENABLED, LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, REVIEW_APPROVED, REVIEW_RETRIES } from "./metadata.js";
import { beadsDetectionStep } from "./steps/beads-detection.js";
import { cleanRepositoryStep } from "./steps/clean-repository.js";
import { taskTrackerDetectionStep } from "./steps/task-tracker-detection.js";
import { createFeatureTaskStep, closeFeatureTaskStep } from "./steps/feature-task-tracker.js";
import { developFeatureStep } from "./steps/develop-feature.js";
import { reviewCodeQualityStep, reviewRequestComplianceStep } from "./steps/review-feature.js";
import { commitStep } from "./steps/commit.js";
import { promptForFeatureStep } from "./steps/prompt-for-feature.js";
import { promptForRepositoryStep } from "./steps/prompt-for-repository.js";
import { selectModelStep } from "./steps/select-model.js";
import { DEVELOPER_MODEL, REVIEWER_MODEL, PROJECT_VALIDATION_RETRIES } from "./metadata.js";
import { projectValidationStep } from "../integrations/project-validation.js";
import type { FactoryOptions } from "./steps/types.js";

export const featureWorkflow: Workflow<FactoryOptions> = {
  name: "Implement feature",
  description: "Checks the target repository, optionally tracks the work, implements and reviews the feature, runs detected project checks, then commits it.",
  startStep: "Enter feature request",
  maxStepExecutions: 100,
  initialMetadata: new Map<string, unknown>([
    [BEADS_ENABLED, false],
    [REVIEW_APPROVED, false],
    [QUALITY_REVIEW_FEEDBACK, []],
    [REQUEST_REVIEW_FEEDBACK, []],
    [LAST_REVIEW_FEEDBACK, ""],
    [REVIEW_RETRIES, 0],
    [PROJECT_VALIDATION_RETRIES, 0],
  ]),
  steps: [promptForFeatureStep, promptForRepositoryStep, beadsDetectionStep, taskTrackerDetectionStep, cleanRepositoryStep, selectModelStep<FactoryOptions>(DEVELOPER_MODEL, "Select reviewer model"), selectModelStep<FactoryOptions>(REVIEWER_MODEL, "Create feature task"), createFeatureTaskStep, developFeatureStep, reviewCodeQualityStep, reviewRequestComplianceStep, projectValidationStep, commitStep, closeFeatureTaskStep],
};
