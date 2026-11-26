# Utility, workflow, and plugin reference

Metafac provides direct utility APIs, caller-owned workflow composition, and a versioned API for third-party plugin steps/checks. It does not select or run a default workflow.

## Agent capability index

The [capability index](capabilities.md) maps current bundled utilities to imports, inputs, results, effects, credentials, and failure behavior.
The [ecosystem support scorecard](ecosystem-support.md) distinguishes tested operations from partial and unsupported language-specific capabilities.

The Rust crate exposes direct, injectable integrations for language builds, tests, package inspection, Android tooling, artifact security and provenance, SBOMs, release evidence, dependency policy, package publication, signing, reproducible builds, Kubernetes deployment, agent-tool contracts, and host-wired MCP handlers; see the [Rust library API and migration status](library-api.md#rust-crate). These direct Rust modules are not TypeScript workflow-step adapters.

## Third-party plugin API

See the [plugin API](plugin-api.md), [authoring guide](../how-to-guides/publish-plugins.md), and [migration guide](../how-to-guides/migrate-to-plugins.md) for canonical package identity, compatibility, and standalone operation contracts. Each step/check declares Zod input and context schemas; `prime` publishes their JSON Schema forms to steer use, and describes only trusted, API-compatible entries without invoking operations. Skills do not carry an enumerated plugin catalog.

The Rust crate includes a Node-backed npm plugin host for the same API v2 packages; its runtime requirements and timeout/cancellation boundary are documented in the [Rust host bridge section](plugin-api.md#rust-host-bridge).

## Workflow samples

| Sample | Composition |
| --- | --- |
| [Feature implementation](workflows/feature-workflows.md) | Reuses model-backed implementation/review steps, technology commands, and task lifecycle utilities. |
| [Issue-to-reviewed-PR template](workflows/issue-to-reviewed-pr.md) | Versioned, editable caller-owned graph with issue triage, validation, review, and a gated PR-creation stage. |
| [Node package manager validation](workflows/node-package-manager-check.md) | Minimal caller-owned test, build, and lint graph with a typechecked packaged source example. |
| [Artifact acceptance](workflows/artifact-uat.md) | Builds once, runs caller-owned black-box checks against a copied artifact, and records its digest. |
| [Closed-bead review](workflows/review-closed-bead.md) | Reuses repository review and explicit finding-approval steps. |
| [Bounded adversarial review](workflows/adversarial-review.md) | Runs architecture, security, and test review with structured findings, finite rework, and human escalation. |
| [Protected release promotion](workflows/release-approval.md) | Uses least-privilege, SHA-pinned GitHub Actions with a separately protected and explicitly approved publication job. |

These compositions are documentation samples, not package defaults. Adapt them in the caller's repository; do not expect the package to select or execute one automatically.

The [npm publication plan](workflows/npm-publication-plan.md) is evaluation only; no npm publishing workflow is enabled.

## Reusable workflow steps

Step declarations under `metafac/workflow/steps/` are graph nodes with `name`, `description`, executable references, and transitions. Workflow Actions and Checks are the schema-driven executable contracts attached to those graph nodes; a graph `Step<T>` is not a composite plugin step. Compose them with `Workflow<T>` and `runWorkflow`; check their documented requirements before use.

## Reusable workflow step references

| Category | Step | Purpose | Reference |
| --- | --- | --- | --- |
| signal | Enter feature request | Collects a task prompt. | [Reference](steps/enter-feature-request.md) |
| signal | Enter repository path | Collects a target path. | [Reference](steps/enter-repository-path.md) |
| signal | Detect Beads | Detects a Beads workspace. | [Reference](steps/detect-beads.md) |
| signal | Detect task tracker | Selects a configured task tracker. | [Reference](steps/detect-task-tracker.md) |
| triage | Check clean repository | Requires a clean Git working tree. | [Reference](steps/check-clean-repository.md) |
| triage | Select developer model | Selects an implementation model. | [Reference](steps/select-developer-model.md) |
| triage | Select reviewer model | Selects a review model. | [Reference](steps/select-reviewer-model.md) |
| triage | Create feature task | Creates a tracked task when enabled. | [Reference](steps/create-feature-task.md) |
| code | Develop feature | Implements a request using a selected model. | [Reference](steps/develop-feature.md) |
| code | Update documentation | Reviews and updates project documentation. | [Reference](steps/update-documentation.md) |
| code | Review code quality | Reviews implementation quality. | [Reference](steps/review-code-quality.md) |
| code | Review request compliance | Checks whether an implementation satisfies its request. | [Reference](steps/review-request-compliance.md) |
| code | Lighthouse audit | Optionally audits a configured web application. | [Reference](steps/lighthouse-audit.md) |
| code | Run Gradle tests | Runs Gradle tests with bounded console output and a retained full log. | [Reference](steps/run-gradle-tests.md) |
| code | Run project tests | Runs detected unit tests or explicitly scoped Vitest browser and Playwright browser/end-to-end suites. | [Usage guide](../how-to-guides/use-unit-test-steps.md) |
| code | Run Maven lifecycle operations | Runs Maven compile, test, verify, or package goals through the project wrapper when available. | [Step contract](steps/maven.md), [usage guide](../how-to-guides/use-maven-steps.md) |
| code | Run Rust validations | Runs scoped Cargo check, test, format-check, and Clippy steps with structured results. | [Reference](steps/rust.md) |
| code | Check Rust dependency policy | Runs explicitly selected cargo-deny license, source, banned-dependency, and optional RustSec advisory checks. | [Step contract](steps/cargo-deny.md), [usage guide](../how-to-guides/use-cargo-deny.md) |
| code | Inspect and verify Rust packages | Lists selected crate contents and verifies Cargo package archives with manifest and archive digests; performs no publishing. | [Contract](steps/rust.md#package-inspection-and-verification), [usage guide](../how-to-guides/use-rust-packages.md) |
| code | Run Go validations | Runs scoped Go build, test, formatting, and vet with package patterns and build tags. | [Reference](steps/go.md) |
| code | Check Go module integrity and privacy | Checks downloaded module-cache integrity and summarizes Go private-module/proxy configuration without exposing raw settings. | [Contract](steps/go.md#module-cache-integrity-and-privacy), [usage guide](../how-to-guides/use-go-module-integrity.md) |
| code | Analyze Go vulnerabilities | Runs govulncheck for an explicit module/workspace and package scope; distinguishes dependency presence from identified call paths and records database-data age. | [Contract](steps/go.md#vulnerability-analysis), [usage guide](../how-to-guides/use-go-vulncheck.md) |
| code | Run .NET validations | Builds and tests a selected solution/project, checks formatting, and records target frameworks and test filters. | [Reference](steps/dotnet.md) |
| code | Run locked NuGet restore and audit | Uses explicit source mapping and audit sources, locked dependencies, and fails closed when advisory data is unavailable. | [Step contract](steps/nuget-restore.md), [usage guide](../how-to-guides/use-nuget-restore.md) |
| code | Pack and publish .NET artifacts | Packs and inspects NuGet packages, or publishes selected framework/RID outputs with file digests; remote NuGet push is a separate host-authorized direct operation. | [Step contract](steps/dotnet-artifacts.md), [usage guide](../how-to-guides/use-dotnet-artifacts.md) |
| code | Run KMP target tests | Runs caller-selected target tasks, checks declared prerequisites, and reports per-target status with toolchain evidence. | [Reference](steps/kmp-target-tests.md) |
| code | Build KMP Apple artifacts | Builds selected macOS framework/XCFramework Gradle tasks, reports slice hashes, and creates a separate SwiftPM binary package. | [Step contract](steps/kmp-apple.md), [usage guide](../how-to-guides/use-kmp-apple-frameworks.md) |
| code | Plan and publish KMP Maven artifacts | Dry-runs explicitly selected Gradle publication tasks; actual publication is a separate host-authorized direct operation. | [Step contract](steps/kmp-publications.md), [usage guide](../how-to-guides/publish-kmp-maven.md) |
| code | Verify and package JVM artifacts | Verifies JAR signature integrity and creates native jpackage installers with digest-bound results. | [Step contract](steps/java-artifacts.md), [usage guide](../how-to-guides/use-java-artifacts.md) |
| code | Run Android managed-device tests | Runs explicitly selected Gradle tasks for configured local or Test Lab devices and inventories requested HTML reports. | [Reference](steps/android-managed-devices.md) |
| code | Run Android instrumentation tests | Runs an explicit instrumentation class/method on selected ADB serials with per-device timeouts. | [Reference](steps/android-instrumentation.md) |
| code | Inspect Android APK artifacts | Reports APK package/version and manifest evidence, verifies the signature, and binds results to the APK SHA-256. | [Step contract](steps/android-apk-inspection.md), [usage guide](../how-to-guides/inspect-android-apk.md) |
| code | Generate and install Android APK sets | Creates device-spec APK sets from AABs and separately authorizes signing and device installation. | [Step contract](steps/android-app-bundle.md), [usage guide](../how-to-guides/use-android-app-bundles.md) |
| code | Generate artifact-specific SBOMs | Produces an explicitly scoped SPDX or CycloneDX JSON inventory for a source directory, package, binary, or digest-pinned container image. | [Step contract](steps/sbom.md), [usage guide](../how-to-guides/use-sbom.md) |
| code | Run Node package scripts | Runs test, build, and lint with a selected package manager and bounded output. | [Reference](../how-to-guides/use-node-package-manager-steps.md) |
| code | Verify npm registry package signatures | Runs `npm audit signatures` for registry signatures and provenance attestations; separate from vulnerability scanning and organization-specific trust policy. | [Step contract](steps/npm-audit-signatures.md), [usage guide](../how-to-guides/use-npm-audit-signatures.md) |
| release | Generate and verify SLSA provenance | Creates an unsigned SLSA v1 statement and verifies a Cosign-signed bundle against pinned signer, artifact, source, builder, build type, and exact parameters. | [Step contract](steps/slsa-provenance.md), [usage guide](../how-to-guides/use-slsa-provenance.md) |
| release | Sign and verify artifact signatures | Authorizes keyless Cosign signatures for package/blob files and digest-pinned containers; verifies against pinned public keys or exact keyless identity and issuer. | [Step contract](steps/artifact-signatures.md), [usage guide](../how-to-guides/use-artifact-signatures.md) |
| release | Create release manifest and promote artifact | Binds checks, SBOM, signature, approval, and destination to one digest, then gates promotion on an exact-digest acknowledgement. | [Reference](steps/release-manifest.md), [usage guide](../how-to-guides/use-release-manifest.md) |
| release | Commit feature | Commits target-repository changes. | [Reference](steps/commit-feature.md) |
| triage | Close feature task | Closes a task after a commit. | [Reference](steps/close-feature-task.md) |
| code | Choose repository | Selects a repository for a review. | [Reference](steps/choose-review-repository.md) |
| code | Choose closed bead | Selects a closed issue. | [Reference](steps/choose-closed-bead.md) |
| code | Review implementation | Assesses a checkout against an issue. | [Reference](steps/review-implementation.md) |
| code | Approve findings | Requests explicit approval before issue creation. | [Reference](steps/approve-findings.md) |
| code | Create finding beads | Creates linked issues for approved findings. | [Reference](steps/create-finding-beads.md) |

## Workflow adapter families

Workflow adapters are optional schema-driven Actions and Checks plus lifecycle graph Steps over direct operations; they do not replace the standalone plugin API. Workflow Actions and Checks declare stable IDs, Zod input/context schemas, `describe()` metadata, and `run`/`evaluate` methods. `Step<T>` remains an orchestration node, not a schema-bearing executable declaration.

| Category | Adapters | Purpose | Reference |
| --- | --- | --- | --- |
| code | Gradle-test, compiler, linter, unit-test, project-validation steps | Run Gradle tests with bounded console output and a retained full log; compose direct verification operations. | [Gradle tests](steps/run-gradle-tests.md), [compiler](../how-to-guides/use-compiler-steps.md), [linter](../how-to-guides/use-linter-steps.md), [unit test](../how-to-guides/use-unit-test-steps.md); [project validation adapter](../../src/workflow/steps/code/project-validation.ts). |
| code | Maven lifecycle steps | Compose Maven compile, test, verify, and package operations with bounded logs and workflow results. | [Step contract](steps/maven.md), [usage guide](../how-to-guides/use-maven-steps.md). |
| code | .NET artifact workflow steps | Create caller-owned pack/publish steps; inspect `.nupkg` contents and retain source, framework, runtime, output, and digest evidence. | [Step contract](steps/dotnet-artifacts.md), [usage guide](../how-to-guides/use-dotnet-artifacts.md); [direct APIs](../../src/integrations/dotnet-artifacts.ts). |
| code | Rust dependency policy step | Runs selected cargo-deny categories with an explicit in-repository policy and locked workspace. | [Step contract](steps/cargo-deny.md), [usage guide](../how-to-guides/use-cargo-deny.md). |
| code | Node package manager steps | Create caller-owned test, build, and lint steps for `npm`, `pnpm`, `yarn`, or `bun`. | [Usage guide](../how-to-guides/use-node-package-manager-steps.md); [direct API](../../src/integrations/node-package-manager.ts). |
| code | Technology command and static-analysis step factories | Create caller-owned steps for explicit build/test commands, arbitrary Gradle tasks, or an analyzer. | [Technology command contract](technology-commands.md), [static analysis](../how-to-guides/use-static-analysis.md). |
| code | KMP Android APK steps | Build with an explicit Gradle task and push only to selected ADB serials after host authorization; installation is separately requested. | [KMP Android contract](technology-commands.md#kmp-android-apk-steps). |
| code | JVM artifact workflow steps | Verify selected JARs and create native installers without exposing signer credentials or publication. | [Step contract](steps/java-artifacts.md), [usage guide](../how-to-guides/use-java-artifacts.md). |
| code | KMP Maven publication plan step | Records explicit Gradle Maven publication tasks and a dry-run plan; publishing is host-side only. | [Step contract](steps/kmp-publications.md), [usage guide](../how-to-guides/publish-kmp-maven.md). |
| code | Android managed-device test steps | Run device-scoped Gradle test tasks while retaining device, SDK, provisioning, skip, and report evidence. | [Step contract](steps/android-managed-devices.md), [usage guide](../how-to-guides/use-android-managed-devices.md). |
| code | Android instrumentation test steps | Run a selected class/method on explicit ADB serials with bounded timeouts and required mutation authorization. | [Step contract](steps/android-instrumentation.md), [usage guide](../how-to-guides/use-android-instrumentation.md). |
| code | Android APK inspection step | Inspect package/version metadata and manifest; verify signature and retain digest-bound tool evidence without asserting publisher trust. | [Step contract](steps/android-apk-inspection.md), [usage guide](../how-to-guides/inspect-android-apk.md). |
| release | SLSA provenance workflow steps | Generate unsigned provenance and fail closed on invalid signature or mismatched subject/source/builder/build claims. | [Step contract](steps/slsa-provenance.md), [usage guide](../how-to-guides/use-slsa-provenance.md); [direct API](../../src/integrations/slsa-provenance.ts). |
| release | Artifact signature workflow steps | Record signing and verification evidence, require host authorization before signing, and fail closed on invalid signatures. | [Step contract](steps/artifact-signatures.md), [usage guide](../how-to-guides/use-artifact-signatures.md); [direct API](../../src/integrations/artifact-signatures.ts). |
| release | Release manifest promotion step | Revalidates source, checks, deployed-artifact SBOM, signature, and exact artifact digest before authorized promotion. | [Step contract](steps/release-manifest.md), [usage guide](../how-to-guides/use-release-manifest.md); [direct API](../../src/integrations/release-manifest.ts). |
| code | SBOM workflow step | Generates and validates one Syft SBOM, retaining generator version, source/deployed-artifact scope, input and output digests. | [Step contract](steps/sbom.md), [usage guide](../how-to-guides/use-sbom.md); [direct API](../../src/integrations/sbom.ts). |
| code | Android App Bundle steps | Build and sign a device-specific APK set, then independently authorize its installation to one connected serial. | [Step contract](steps/android-app-bundle.md), [usage guide](../how-to-guides/use-android-app-bundles.md). |
| signal | Host, network, and system-resource actions, checks, and steps | Collect local diagnostics and gate on structured results. | [Host adapters](../../src/workflow/actions/host-diagnostics.ts), [network adapters](../../src/workflow/actions/network-diagnostics.ts), [resource adapters](../../src/workflow/actions/system-resources.ts); [direct capability contracts](capabilities.md). |
| triage | Task-tracker actions and steps | Create, read, or close provider-neutral work items. | [Task tracker guide](../how-to-guides/use-task-tracker-steps.md). |
| release | Git workflow actions and steps | Change/create branches, prepare exact-commit backport branches, merge a base branch, or push explicitly. | [Git workflow guide](../how-to-guides/use-git-workflow-steps.md). |
| release | Pull-request actions, check, and steps | Create/read PRs, verify exact-head checks, and explicitly merge. | [Pull-request guide](../how-to-guides/use-pull-request-steps.md). |
| workflow actions/checks | SSH actions and readiness check | Execute a declared remote command or transfer files with strict SSH settings. | [SSH example](../../examples/ssh-workflow.ts); [direct capability contract](capabilities.md). |

## Direct integration guides

- [Mutation retries and recovery](mutation-retries.md)
- [Durable caller-owned work-item state](../how-to-guides/use-work-items.md)
- [Authorized factory intake](../how-to-guides/use-factory-intake.md)
- [Bounded factory queue and leases](../how-to-guides/use-factory-queue.md)
- [Select an explicit local or remote execution provider](../how-to-guides/use-execution-providers.md)
- [Append durable, bounded work-item run events](../how-to-guides/use-run-journal.md)
- [Create isolated work-item workspaces](../how-to-guides/use-isolated-workspaces.md)
- [Choose review depth from change risk](../how-to-guides/use-review-risk-policy.md)
- [Create source-bound reviewer evidence](../how-to-guides/create-reviewer-evidence.md)
- [Classify run failures and recovery paths](../how-to-guides/classify-run-failures.md)
- [Suggest issue classification and duplicate candidates](../how-to-guides/use-issue-triage.md)
- [Run a bug reproduction before implementation](../how-to-guides/run-bug-reproduction.md)
- [Use an independent read-only reviewer](../how-to-guides/use-independent-reviewer.md)
- [Use commit-bound CI feedback](../how-to-guides/use-commit-bound-ci-feedback.md)
- [Compose workflows and consume structured run events](../how-to-guides/compose-workflows.md)
- [Compare performance, artifact-size, and Android Macrobenchmark budgets](../how-to-guides/use-performance-budgets.md)
- [Source and artifact evidence](capabilities.md#source-and-artifact-evidence)
- [Task trackers](../how-to-guides/use-task-tracker-steps.md)
- [Pull requests](../how-to-guides/use-pull-request-steps.md)
- [Git operations](../how-to-guides/use-git-workflow-steps.md)
- [Compilers](../how-to-guides/use-compiler-steps.md)
- [GitHub issue, pull-request, review, and Actions context](../how-to-guides/use-github-context.md)
- [Linters](../how-to-guides/use-linter-steps.md)
- [Unit tests](../how-to-guides/use-unit-test-steps.md)
- [Run Gradle tests with bounded output](../how-to-guides/use-gradle-test-step.md)
- [Run Maven lifecycle operations](../how-to-guides/use-maven-steps.md)
- [Verify Gradle dependencies against reviewed metadata](../how-to-guides/use-gradle-dependency-verification.md)
- [Inspect Gradle Wrapper and JVM requirements](../how-to-guides/inspect-gradle-environment.md)
- [Inspect Gradle lockfile drift and build-cache configuration](../how-to-guides/inspect-gradle-build-diagnostics.md)
- [Run Kotlin static analysis with structured findings](../how-to-guides/use-kotlin-analysis.md)
- [Run Android Gradle managed-device tests](../how-to-guides/use-android-managed-devices.md)
- [Run scoped Android instrumentation tests](../how-to-guides/use-android-instrumentation.md)
- [Inspect Android APK metadata and signatures](../how-to-guides/inspect-android-apk.md)
- [Generate and install APK sets from Android App Bundles](../how-to-guides/use-android-app-bundles.md)
- [Run Go race tests and collect coverage](../how-to-guides/use-go-test-profiles.md)
- [Verify JAR signatures and create native installers](../how-to-guides/use-java-artifacts.md)
- [Sign and verify artifact signatures](../how-to-guides/use-artifact-signatures.md)
- [Create a release manifest and promote the verified artifact](../how-to-guides/use-release-manifest.md)
- [Deploy an immutable image to Kubernetes](../how-to-guides/use-kubernetes-deployment.md)
- [Plan and publish selected KMP Maven publications](../how-to-guides/publish-kmp-maven.md)
- [Project diagnostic workflow status](../how-to-guides/project-workflow-status.md)
- [Run commands with retained output logs](../how-to-guides/run-logged-command.md)
- [Gate workflows on elapsed-time and spend budgets](../how-to-guides/use-run-budgets.md)
- [Export redacted workflow lifecycle traces](../how-to-guides/export-workflow-traces.md)
- [Plan artifact cleanup without deleting protected evidence](../how-to-guides/retain-artifacts.md)
- [Bind validation and delivery to a source snapshot](../how-to-guides/bind-delivery-to-source-snapshot.md)
- [Record declared agent context and detect drift](../how-to-guides/record-agent-context.md)
- [Select impacted tests with a safe fallback](../how-to-guides/select-impacted-tests.md)
- [Retain flaky-test attempts and environment evidence](../how-to-guides/track-flaky-tests.md)
- [Read commit-bound GitHub Actions or GitLab CI status](../how-to-guides/read-ci-status.md)
- [Run commands on exact-OS and architecture workers](../how-to-guides/use-platform-workers.md)
- [Compare artifacts from pinned isolated builds](../how-to-guides/verify-reproducible-builds.md)
- [Publish package or container artifacts through a host](../how-to-guides/publish-registry-artifacts.md)
- [Build, scan, sign, and publish container images](../how-to-guides/release-container-images.md)
- [Parse source-bound LCOV coverage evidence](../how-to-guides/parse-coverage-evidence.md)
- [Expose selected tools through an MCP host](../how-to-guides/use-mcp-adapter.md)
- [Validate versioned factory policy before runs](../how-to-guides/configure-factory-policy.md)
- [Sign platform artifacts through a host](../how-to-guides/use-platform-signing.md)
- [Use secrets for an authorized command](../how-to-guides/use-scoped-secrets.md)
- [Node package manager scripts with bounded output](../how-to-guides/use-node-package-manager-steps.md)
- [Verify npm registry signatures and provenance](../how-to-guides/use-npm-audit-signatures.md)
- [Static analysis](../how-to-guides/use-static-analysis.md)
- [Security scanning](../how-to-guides/use-security-scan-steps.md)
- [Check Rust dependency policy with cargo-deny](../how-to-guides/use-cargo-deny.md)
- [Container checks](../how-to-guides/use-container-checks.md)
- [Lighthouse](../how-to-guides/use-lighthouse.md)

See the [capability index](capabilities.md), [workflow samples](workflows/feature-workflows.md), and [library API](library-api.md) for direct integrations and adapters.
