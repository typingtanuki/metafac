# Workflow and step reference

This is the catalog of workflows registered in `src/workflow/catalog.ts` and their steps. A workflow is a directed graph: switches may skip a step, gates/actions may fail the run, and retries follow explicit edges. Shared step references below describe the implementation used by each feature workflow; technology workflows add the listed build/test steps.

## Workflows

| Workflow | What it does | Detailed reference |
| --- | --- | --- |
| Java Gradle workflow | Implements a feature and runs Gradle build and test. | [Java Gradle](workflows/java-gradle.md) |
| pnpm workflow | Implements a feature and runs pnpm build and test scripts. | [pnpm](workflows/pnpm.md) |
| npm workflow | Implements a feature and runs npm build and test scripts. | [npm](workflows/npm.md) |
| Jest workflow | Implements a feature and runs the explicitly selected Jest suite. | [Jest](workflows/jest.md) |
| Kotlin Gradle workflow | Implements a feature and runs Kotlin Gradle build and test. | [Kotlin Gradle](workflows/kotlin-gradle.md) |
| KMP Gradle workflow | Implements a feature and runs Gradle build and allTests. | [KMP Gradle](workflows/kmp-gradle.md) |
| Review closed feature bead | Reviews a closed bead against the current checkout and optionally creates approved finding beads. | [Review closed bead](workflows/review-closed-bead.md) |

## Shared feature workflow steps

Declarations are grouped under `src/workflow/steps/` by lifecycle category.

| Category | Step | Purpose | Reference |
| --- | --- | --- | --- |
| signal | Enter feature request | Collects the requested feature. | [Reference](steps/enter-feature-request.md) |
| signal | Enter repository path | Collects the target checkout path. | [Reference](steps/enter-repository-path.md) |
| signal | Detect Beads | Detects a Beads workspace. | [Reference](steps/detect-beads.md) |
| signal | Detect task tracker | Selects the configured or detected work tracker. | [Reference](steps/detect-task-tracker.md) |
| triage | Check clean repository | Requires a clean Git working tree. | [Reference](steps/check-clean-repository.md) |
| triage | Select developer model | Selects the implementation model. | [Reference](steps/select-developer-model.md) |
| triage | Select reviewer model | Selects the review model independently. | [Reference](steps/select-reviewer-model.md) |
| triage | Create feature task | Creates the tracked feature task when enabled. | [Reference](steps/create-feature-task.md) |
| code | Develop feature | Implements the request using the developer model. | [Reference](steps/develop-feature.md) |
| code | Update documentation | Reviews project documentation against the implemented project and applies required updates. | [Reference](steps/update-documentation.md) |
| code | Review code quality | Reviews implementation quality and routes feedback to development. | [Reference](steps/review-code-quality.md) |
| code | Review request compliance | Checks whether the request is satisfied. | [Reference](steps/review-request-compliance.md) |
| release | Commit feature | Stages and commits the target repository changes. | [Reference](steps/commit-feature.md) |
| triage | Close feature task | Closes the created tracker task after commit. | [Reference](steps/close-feature-task.md) |
| validate | Technology build/test | Runs each workflow's explicit commands; see workflow-specific references. | [Reference](steps/technology-build-test.md) |
| code | Lighthouse audit | Optionally audits a configured, already-running web application after build/test. | [Reference](steps/lighthouse-audit.md) |

## Review closed feature bead steps

| Step | Purpose | Reference |
| --- | --- | --- |
| Choose repository | Selects the checkout to review. | [Reference](steps/choose-review-repository.md) |
| Choose closed bead | Selects a closed issue from the repository's Beads workspace. | [Reference](steps/choose-closed-bead.md) |
| Select reviewer model | Uses the shared reviewer-model selection step. | [Reference](steps/select-reviewer-model.md) |
| Review implementation | Assesses the checkout against the selected bead and records findings. | [Reference](steps/review-implementation.md) |
| Approve findings | Previews findings and asks for explicit approval. | [Reference](steps/approve-findings.md) |
| Create finding beads | Creates linked bug beads for approved findings. | [Reference](steps/create-finding-beads.md) |

## Keeping this reference current

When adding, removing, renaming, or changing a registered workflow or step, update this catalog and the linked detail pages in the same change. Keep workflow names and graph composition aligned with `src/workflow/catalog.ts`, `src/workflow/technology-workflows.ts`, and `src/workflow/review-workflow.ts`. Update parameter, requirement, and behavior details when implementation changes. Run `pnpm typecheck && pnpm test` and verify all relative links before merging.
