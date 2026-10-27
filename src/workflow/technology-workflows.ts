import type { Workflow, Step } from "./types.js";
import { BEADS_ENABLED, LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, REVIEW_APPROVED, REVIEW_RETRIES } from "./metadata.js";
import { beadsDetectionStep } from "./steps/signal/beads-detection.js";
import { cleanRepositoryStep } from "./steps/triage/clean-repository.js";
import { taskTrackerDetectionStep } from "./steps/signal/task-tracker-detection.js";
import { createFeatureTaskStep, closeFeatureTaskStep } from "./steps/triage/feature-task-tracker.js";
import { developFeatureStep } from "./steps/code/develop-feature.js";
import { updateDocumentationStep } from "./steps/code/update-documentation.js";
import { reviewCodeQualityStep, reviewRequestComplianceStep } from "./steps/code/review-feature.js";
import { commitStep } from "./steps/release/commit.js";
import { promptForFeatureStep } from "./steps/signal/prompt-for-feature.js";
import { promptForRepositoryStep } from "./steps/signal/prompt-for-repository.js";
import { selectModelStep } from "./steps/triage/select-model.js";
import { DEVELOPER_MODEL, REVIEWER_MODEL } from "./metadata.js";
import { bothReviewsCoverSameSourceCheck } from "./checks/review-approved.js";
import type { FactoryOptions } from "./steps/types.js";
import { createTechnologySteps } from "../integrations/technology-commands.js";
import { lighthouseAuditStep } from "./steps/code/lighthouse-audit.js";

type Technology = "java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle" | "kmp-gradle";
function technologyWorkflow(name: string, description: string, technology: Technology): Workflow<FactoryOptions> {
  const validationSteps = createTechnologySteps(technology);
  const steps: Step<FactoryOptions>[] = [
    promptForFeatureStep, promptForRepositoryStep, beadsDetectionStep, taskTrackerDetectionStep, cleanRepositoryStep,
    selectModelStep<FactoryOptions>(DEVELOPER_MODEL, "Select reviewer model"),
    selectModelStep<FactoryOptions>(REVIEWER_MODEL, "Create feature task"),
    createFeatureTaskStep, developFeatureStep, updateDocumentationStep, reviewCodeQualityStep,
    { ...reviewRequestComplianceStep, next: { check: bothReviewsCoverSameSourceCheck, onPass: validationSteps[0]!.name, onFailure: "Develop feature" } },
    ...validationSteps.map((step, index) => ({ ...step, next: validationSteps[index + 1]?.name ?? lighthouseAuditStep.name })),
    lighthouseAuditStep, commitStep, closeFeatureTaskStep,
  ];
  return {
    name, description, startStep: "Enter feature request", maxStepExecutions: 100,
    initialMetadata: new Map<string, unknown>([
      [BEADS_ENABLED, false], [REVIEW_APPROVED, false], [QUALITY_REVIEW_FEEDBACK, []],
      [REQUEST_REVIEW_FEEDBACK, []], [LAST_REVIEW_FEEDBACK, ""], [REVIEW_RETRIES, 0],
    ]),
    steps,
  };
}
export const javaGradleWorkflow = technologyWorkflow("Java Gradle workflow", "Implement a feature, then run the explicit Gradle build and JUnit test tasks.", "java-gradle");
export const pnpmWorkflow = technologyWorkflow("pnpm workflow", "Implement a feature, then run the pnpm build and test scripts.", "pnpm");
export const npmWorkflow = technologyWorkflow("npm workflow", "Implement a feature, then run the npm build and test scripts.", "npm");
export const jestWorkflow = technologyWorkflow("Jest workflow", "Implement a feature, then run the explicitly selected Jest test suite.", "jest");
export const kotlinGradleWorkflow = technologyWorkflow("Kotlin Gradle workflow", "Implement a feature, then run the Kotlin Gradle build and test tasks.", "kotlin-gradle");
export const kmpGradleWorkflow = technologyWorkflow("KMP Gradle workflow", "Implement a feature, then run the Gradle build and allTests tasks.", "kmp-gradle");
