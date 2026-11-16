# Feature workflow sample

This package has no built-in or registered workflows. Compose a workflow in the calling agent's repository using exported steps and utility integrations. This sample reconstructs the former feature workflow: request/repository prompts, optional Beads/task tracking, clean-tree gate, role-specific model selection, implementation/documentation/review, technology validation, optional Lighthouse audit, commit, and task closure.

```ts
import type { Workflow, Step } from "metafac/workflow/types";
import { LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK, REVIEW_APPROVED, REVIEW_RETRIES, DEVELOPER_MODEL, REVIEWER_MODEL } from "metafac/workflow/metadata";
import { bothReviewsCoverSameSourceCheck } from "metafac/workflow/checks/review-approved";
import { beadsDetectionStep } from "metafac/workflow/steps/signal/beads-detection";
import { promptForFeatureStep } from "metafac/workflow/steps/signal/prompt-for-feature";
import { promptForRepositoryStep } from "metafac/workflow/steps/signal/prompt-for-repository";
import { taskTrackerDetectionStep } from "metafac/workflow/steps/signal/task-tracker-detection";
import { cleanRepositoryStep } from "metafac/workflow/steps/triage/clean-repository";
import { createFeatureTaskStep, closeFeatureTaskStep } from "metafac/workflow/steps/triage/feature-task-tracker";
import { selectModelStep } from "metafac/workflow/steps/triage/select-model";
import { developFeatureStep } from "metafac/workflow/steps/code/develop-feature";
import { updateDocumentationStep } from "metafac/workflow/steps/code/update-documentation";
import { reviewCodeQualityStep, reviewRequestComplianceStep } from "metafac/workflow/steps/code/review-feature";
import { lighthouseAuditStep } from "metafac/workflow/steps/code/lighthouse-audit";
import { commitStep } from "metafac/workflow/steps/release/commit";
import { createTechnologySteps } from "metafac/workflow/steps/code/technology-commands";
import { createGradleStep } from "metafac/workflow/steps/code/technology-commands";
import { createKmpTestSteps } from "metafac/workflow/steps/code/kmp-tests";
import type { FactoryOptions } from "metafac/workflow/steps/types";

type Technology = "java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle";
function featureWorkflow(name: string, description: string, technology: Technology): Workflow<FactoryOptions> {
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

export const examplePnpmWorkflow = featureWorkflow("pnpm workflow", "Implement a feature, then run the pnpm build and test scripts.", "pnpm");
```

The sample selects developer and reviewer models independently before their consumers. Adapt the technology validation and task-tracker steps to the caller's requirements; do not add a workflow to metafac itself.

## Mutation scope and caller authorization

The clean-repository step runs before implementation and fails if the checkout has staged, unstaged, or untracked changes; it does not clean or preserve them. The quality and request reviews are model-backed gates, not human approval. Both must approve the same source snapshot before project validation can proceed.

The commit step mutates local Git history. This sample does not set `FactoryOptions.commitPaths`, so `commitReviewedChanges` uses `git add -A` and stages all non-ignored Git-addable changes in the repository. The caller must authorize that full scope or supply repository-relative `commitPaths` to constrain it. The source must still match the reviewed and validated snapshot at commit time. No branch change, push, or pull-request operation is included.

When enabled, the task-tracker steps create a task in the detected/configured provider and close that task after commit; the target provider and credentials determine whether this affects local Beads or an external service. The caller must authorize those task changes separately. Adapt the sample to the target repository, toolchain side effects, task provider, and requested commit scope before invoking it.

## Technology variants

- Java Gradle: `createTechnologySteps("java-gradle")` runs the explicit Gradle `build` and `test` tasks.
- pnpm: `createTechnologySteps("pnpm")` runs the target's `build` and `test` scripts.
- npm: `createTechnologySteps("npm")` runs the target's `build` and `test` scripts.
- Jest: `createTechnologySteps("jest")` runs the explicitly selected Jest suite offline.
- Kotlin Gradle: `createTechnologySteps("kotlin-gradle")` runs Gradle `build` and `test`.
- Kotlin Multiplatform: compose `createGradleStep("build")` with `createKmpTestSteps([{ target: "JVM", task: "jvmTest" }, { target: "iOS Simulator", task: ":shared:iosSimulatorArm64Test" }])`; see the [target-aware KMP test reference](../steps/kmp-target-tests.md).

Build/test steps fail rather than silently skip missing commands. The optional Lighthouse step runs only when the target has Lighthouse configuration. See [the Lighthouse step reference](../steps/lighthouse-audit.md).
