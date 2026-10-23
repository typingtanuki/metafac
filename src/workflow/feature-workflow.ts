import type { Workflow } from "./types.js";
import { BEADS_ENABLED } from "./metadata.js";
import { beadsDetectionStep } from "./steps/beads-detection.js";
import { cleanRepositoryStep } from "./steps/clean-repository.js";
import { createBeadStep } from "./steps/create-bead.js";
import { developFeatureStep } from "./steps/develop-feature.js";
import { commitStep } from "./steps/commit.js";
import { closeBeadStep } from "./steps/close-bead.js";
import type { FactoryOptions } from "./steps/types.js";

export const featureWorkflow: Workflow<FactoryOptions> = {
  name: "Implement feature",
  description: "Checks the target repository, optionally tracks the work in Beads, implements and reviews the feature, then commits it.",
  initialMetadata: new Map([[BEADS_ENABLED, false]]),
  steps: [beadsDetectionStep, cleanRepositoryStep, createBeadStep, developFeatureStep, commitStep, closeBeadStep],
};
