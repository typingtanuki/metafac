import type { Workflow } from "./types.js";
import { BEADS_ENABLED, REVIEW_APPROVED, REVIEW_FEEDBACK, REVIEW_RETRIES } from "./metadata.js";
import { beadsDetectionStep } from "./steps/beads-detection.js";
import { cleanRepositoryStep } from "./steps/clean-repository.js";
import { createBeadStep } from "./steps/create-bead.js";
import { developFeatureStep } from "./steps/develop-feature.js";
import { reviewFeatureStep } from "./steps/review-feature.js";
import { commitStep } from "./steps/commit.js";
import { closeBeadStep } from "./steps/close-bead.js";
import { promptForFeatureStep } from "./steps/prompt-for-feature.js";
import { promptForRepositoryStep } from "./steps/prompt-for-repository.js";
import type { FactoryOptions } from "./steps/types.js";

export const featureWorkflow: Workflow<FactoryOptions> = {
  name: "Implement feature",
  description: "Checks the target repository, optionally tracks the work in Beads, implements and reviews the feature, then commits it.",
  startStep: "Enter feature request",
  maxStepExecutions: 100,
  initialMetadata: new Map<string, unknown>([
    [BEADS_ENABLED, false],
    [REVIEW_APPROVED, false],
    [REVIEW_FEEDBACK, []],
    [REVIEW_RETRIES, 0],
  ]),
  steps: [promptForFeatureStep, promptForRepositoryStep, beadsDetectionStep, cleanRepositoryStep, createBeadStep, developFeatureStep, reviewFeatureStep, commitStep, closeBeadStep],
};
