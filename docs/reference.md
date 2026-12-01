# Reference

Precise contracts for the Rust library, CLI, supported operations, and caller-owned workflow examples. Historical step notes and workflow samples are reference material, not ready-made factory presets. This index covers the current pages under [reference](reference/); keep it in sync when that collection changes.

## Core references

- [Rust building blocks for agent software factories](reference/capabilities.md) — Maps Metafac Rust operations by task so agents can select narrow, bounded building blocks for repository-specific, team-shared software factories.
- [Native CLI reference](reference/cli.md) — Documents installation, command behavior, trust prompts, and operational boundaries of the Rust CLI.
- [Ecosystem support scorecard](reference/ecosystem-support.md) — This scorecard describes the Rust crate's implemented operation areas, not exhaustive language/toolchain coverage.
- [Metafac building blocks and workflow reference](reference/index.md) — Maps Metafac Rust building blocks and workflow contracts for agents designing repository-specific, team-shared software factories.
- [Library API](reference/library-api.md) — Metafac's primary library and CLI are Rust.
- [Mutation retry and recovery contracts](reference/mutation-retries.md) — A timeout or process failure can leave an external write's outcome unknown.
- [Cross-platform Rust support](reference/platform-support.md) — Metafac's native crate and CLI target Linux, macOS, and Windows.
- [Plugin API](reference/plugin-api.md) — Metafac plugins publish reusable steps and checks as npm packages.
- [Former workflow-step reference](reference/steps.md) — Historical workflow-step references mapped to current Rust operations; no Rust step-adapter catalog is provided.
- [Technology build/test commands](reference/technology-commands.md) — metafac::technology_commands exposes explicit command factories and bounded execution.
- [Test report handling](reference/test-reports.md) — The Rust crate exposes parse_test_reports through metafac::test_reports.
- [Repository software-factory workflow samples](reference/workflows.md) — Introduces caller-owned workflow examples as building blocks for repository-specific, team-shared software factories; clarifies that the CLI has no default factory catalog or runner.

## Former workflow-step notes

- [Android APK inspection operation](reference/steps/android-apk-inspection.md) — The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Android App Bundle APK-set steps](reference/steps/android-app-bundle.md) — createAndroidApkSetBuildStep(selection, authorizeSigning, runtime?) creates a step that runs bundletool build-apks for one repository-contained…
- [Android instrumentation operation](reference/steps/android-instrumentation.md) — The former TypeScript createAndroidInstrumentationTestStep adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Android managed-device test operation](reference/steps/android-managed-devices.md) — There is no Rust workflow-step adapter or packaged workflow catalog.
- [Approve findings](reference/steps/approve-findings.md) — The former TypeScript operator-approval workflow action is not part of the Rust crate.
- [Artifact signature operations](reference/steps/artifact-signatures.md) — The former TypeScript workflow adapters are not part of the Rust crate; there is no packaged workflow-step catalog.
- [Cargo Deny dependency policy operation](reference/steps/cargo-deny.md) — The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Clean-repository gate](reference/steps/check-clean-repository.md) — This former TypeScript workflow step has no Rust step adapter or packaged feature workflow.
- [Choose closed Bead](reference/steps/choose-closed-bead.md) — The former TypeScript interactive Bead-selection step is not part of the Rust crate.
- [Choose repository](reference/steps/choose-review-repository.md) — The former TypeScript repository prompt is not part of the Rust crate.
- [Close feature task](reference/steps/close-feature-task.md) — Rust provides direct task-tracker operations, including close_task, in task_tracker.
- [Commit feature](reference/steps/commit-feature.md) — The former TypeScript commit step and its commitPaths workflow-factory option are not part of the Rust crate; there is no packaged feature…
- [Create feature task](reference/steps/create-feature-task.md) — Rust exposes direct create_task operations in task_tracker.
- [Create finding Beads](reference/steps/create-finding-beads.md) — The former TypeScript closed-Bead review's finding approval and creation composition is not part of the Rust crate.
- [Detect Beads](reference/steps/detect-beads.md) — The former TypeScript Beads-detection workflow step is not part of the Rust crate.
- [Detect task tracker](reference/steps/detect-task-tracker.md) — The former TypeScript tracker-detection step is not part of the Rust crate.
- [Develop feature](reference/steps/develop-feature.md) — The former TypeScript model-backed feature-development step is not part of the Rust crate.
- [.NET artifact operations](reference/steps/dotnet-artifacts.md) — There are no Rust workflow-step factories or packaged workflow catalog.
- [.NET command operations](reference/steps/dotnet.md) — The former TypeScript createDotnetSteps adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Enter feature request](reference/steps/enter-feature-request.md) — The former TypeScript interactive feature-request prompt is not part of the Rust crate.
- [Enter repository path](reference/steps/enter-repository-path.md) — The former TypeScript interactive repository-path prompt is not part of the Rust crate.
- [Go operations](reference/steps/go.md) — The former TypeScript createGoSteps sequence is not part of the Rust crate; there is no packaged workflow-step catalog.
- [JVM artifact operations](reference/steps/java-artifacts.md) — The former TypeScript workflow-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog.
- [Kotlin Multiplatform Apple artifact operations](reference/steps/kmp-apple.md) — The former TypeScript workflow-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog.
- [Kotlin Multiplatform Maven publication operations](reference/steps/kmp-publications.md) — There is no Rust workflow-step adapter or packaged publication workflow.
- [Kotlin Multiplatform target testing](reference/steps/kmp-target-tests.md) — The former TypeScript createKmpTestSteps adapter and its per-target prerequisite/result workflow are not part of the Rust crate.
- [Lighthouse audit operation](reference/steps/lighthouse-audit.md) — The former TypeScript workflow step and feature-workflow integration are not part of the Rust crate.
- [Maven command operations](reference/steps/maven.md) — The former TypeScript createMavenSteps composition is not part of the Rust crate; there is no packaged workflow-step catalog.
- [npm registry signature verification operation](reference/steps/npm-audit-signatures.md) — The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Locked NuGet restore and audit operation](reference/steps/nuget-restore.md) — There is no Rust workflow-step adapter or packaged workflow catalog.
- [Release manifest operations](reference/steps/release-manifest.md) — The former TypeScript createReleasePromotionStep adapter is not part of the Rust crate; there is no packaged release workflow.
- [Review code quality](reference/steps/review-code-quality.md) — The former TypeScript model-backed quality-review step is not part of the Rust crate.
- [Review implementation](reference/steps/review-implementation.md) — The former TypeScript closed-Bead model-review action is not part of the Rust crate.
- [Review request compliance](reference/steps/review-request-compliance.md) — The former TypeScript model-backed request-review step and source-bound review gate are not part of the Rust crate.
- [Gradle test operation](reference/steps/run-gradle-tests.md) — The former TypeScript workflow Action/step adapters are not part of the Rust crate; there is no packaged workflow-step catalog.
- [Rust command and package operations](reference/steps/rust.md) — There is no Rust createRustSteps adapter or packaged workflow-step catalog.
- [Artifact SBOM operation](reference/steps/sbom.md) — The former TypeScript createSbomStep adapter is not part of the Rust crate; there is no packaged workflow-step catalog.
- [Select developer model](reference/steps/select-developer-model.md) — The former TypeScript Pi model-selection step is not part of the Rust crate.
- [Select reviewer model](reference/steps/select-reviewer-model.md) — The former TypeScript Pi reviewer-model selection step is not part of the Rust crate.
- [SLSA provenance operations](reference/steps/slsa-provenance.md) — The former TypeScript release-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog.
- [Update documentation](reference/steps/update-documentation.md) — The former TypeScript Pi-backed documentation-update workflow step is not part of the Rust crate.

## Workflow samples

- [Adversarial review composition](reference/workflows/adversarial-review.md) — The former .metafac/scripts/adversarial-review-sample.ts example was removed with the TypeScript workflow implementation.
- [Artifact acceptance composition](reference/workflows/artifact-uat.md) — The former .metafac/scripts/artifact-uat-sample.ts was removed with the TypeScript workflow implementation.
- [Repository-owned factory pipelines](reference/workflows/feature-workflows.md) — Metafac's Rust graph API can serve as the orchestration layer for a repository-owned factory pipeline.
- [Issue-to-reviewed-PR workflow](reference/workflows/issue-to-reviewed-pr.md) — The compile-checked Rust caller-owned sample accepts the caller's actions and builds a graph; it does not provide defaults or run work during…
- [Node package manager validation](reference/workflows/node-package-manager-check.md) — Node projects remain supported by Rust's direct package-manager API.
- [npm publication plan — not enabled](reference/workflows/npm-publication-plan.md) — This decision plan applies only to a future standalone npm plugin package, not the Metafac repository's root release.
- [Protected GitHub release workflow sample](reference/workflows/release-approval.md) — This is a caller-owned GitHub Actions template, not a workflow installed or executed by Metafac.
- [Closed-Bead review composition](reference/workflows/review-closed-bead.md) — This package has no built-in closed-Bead review workflow or TypeScript step adapters.
