---
name: metafac
description: Use Metafac's typed repository, Git, diagnostics, validation, security, workflow utilities, and trusted plugin capability context from an LLM coding agent.
---

# Metafac utilities

Metafac provides a TypeScript utility library and a CLI for repository setup, trusted project-local plugin management, and capability discovery. It has no default workflow catalog. Import focused APIs from `metafac/integrations/*` or `metafac/workflow/*`; use the CLI for setup and plugin lifecycle.

Before use, inspect the exported symbols and types for the selected module. Prefer one bounded utility call over composing a workflow when a direct integration suffices. Follow its documented input, side-effect, credential, timeout, and result contracts.

## Prefer bounded agent tools

For tests, builds, linting, and other supported operations, check the project instructions, skills, and `metafac prime` context for a provided wrapper before invoking a native command. Use that wrapper instead of substituting ad hoc flags or configuration; fixed arguments and error handling reduce divergence from CI/CD. If no wrapper covers the operation, use the native command and say so. Prefer concise summaries, and inspect a retained full-output log only when needed to diagnose a failure. These tools primarily serve reliable agent use; CI/CD use is secondary.

For task-oriented API selection, read the [capability index](../../../docs/reference/capabilities.md); for exact schemas and boundaries, read the [library API](../../../docs/reference/library-api.md). `agentToolContracts` covers selected operations only; it is not a complete registry or dispatcher, and a host must wire tools and enforce authorization.

For work requiring explicit sequencing, compose a caller-owned `Workflow` from reusable steps/actions/checks and run it with `runWorkflow`. Use the [workflow samples](../../../docs/reference/workflows/) as examples, not defaults. Put caller-owned workflow composition under `.metafac/`; `metafac init` does not generate a workflow. Keep composition code out of Metafac's production source.

## TypeScript, browser, and end-to-end tests

Use `runUnitTests` / `runUnitTestsStep` for explicitly selected test scope. Vitest supports unit tests and configured browser projects; select it explicitly because Vitest is not auto-detected. Playwright browser and end-to-end runs also require explicit framework/scope, and browser runs require project names. This prevents generic project validation from silently launching browsers or E2E effects. Review the [test runner guide](../../../docs/how-to-guides/use-unit-test-steps.md) for local app, browser-installation, artifact, and timeout considerations.

## Android managed-device tests

For Gradle-managed Android device tests, use `runAndroidManagedDeviceTests` or compose `createAndroidManagedDeviceTestStep` instead of invoking the selected Gradle task ad hoc. Inspect the device task, API/image requirements, HTML report paths, provider, side effects, and status contract in the [managed-device guide](../../../docs/how-to-guides/use-android-managed-devices.md) before invocation. Select explicit task paths and authorize local emulator/SDK provisioning or Firebase Test Lab use. The wrapper retains per-device outcomes, log references, and checked report paths; it does not provision SDK packages or configure Android Gradle Plugin/Firebase DSL.

For connected-device APK pushes and instrumentation tests, select exact ADB serials and provide a trusted host-owned authorizer for every device mutation. Use the [scoped instrumentation guide](../../../docs/how-to-guides/use-android-instrumentation.md) for filters, timeouts, callback requests, and failure behavior. Never treat ADB's `device` state as user authorization.

## Android APK inspection

For APK metadata and signature evidence, use `inspectAndroidApk` or compose `createAndroidApkInspectionStep`. Select an APK inside the repository and retain the SHA-256 and manifest/signature log references. A valid `apksigner` result does not establish publisher identity; `publisherIdentity` is `not-assessed`, and signer fingerprints require an independent trust policy. Use the [APK inspection guide](../../../docs/how-to-guides/inspect-android-apk.md).

## Android App Bundle operations

An AAB is not directly installable. Use `buildAndroidApkSet` with an explicit device specification and host-owned signing authorizer; use `installAndroidApkSet` separately with one connected serial and the Android device-mutation authorizer. Approve exact artifact digests and signing mode before each mutation. Keystore passwords are provided only by protected file paths, never inline values. Review the [App Bundle guide](../../../docs/how-to-guides/use-android-app-bundles.md) for output collision, timeout, and partial-failure behavior.

## Rust dependency policy

Use `runCargoDenyChecks` or compose `createCargoDenyStep` with explicit categories and a reviewed, version-controlled `deny.toml`. License/source/bans checks are separate from vulnerability scanning; enable `advisories` only when RustSec coverage is intentional alongside or instead of overlapping OSV-Scanner coverage. Keep exceptions reasoned and policy updates reviewed. See the [cargo-deny guide](../../../docs/how-to-guides/use-cargo-deny.md).

## Rust package inspection

Use `listRustPackageFiles` to inspect Cargo's `package --list` output for explicit workspace crates, and `verifyRustPackages` to run normal `cargo package --locked` verification. Review file lists, manifest digests, and artifact digests; temporary `.crate` files are deleted after hashing, and provenance is `not-assessed`. These operations require an existing lockfile, may access registries, and execute package build scripts. They never publish. See the [Rust package guide](../../../docs/how-to-guides/use-rust-packages.md).

## KMP Apple frameworks and SwiftPM

For Kotlin Multiplatform Apple binaries, compose `createKmpAppleFrameworkBuildStep` with explicitly selected Gradle tasks and repository-relative `.framework`/`.xcframework` output paths. The operation requires macOS, Xcode Command Line Tools, and Swift; results include actual architecture slices and artifact hashes. Use `createKmpAppleSwiftPmPackageStep` separately to create a checksum-bound SwiftPM ZIP and `Package.swift` for an explicit HTTPS archive URL. It never uploads or publishes and refuses to overwrite outputs. See the [KMP Apple guide](../../../docs/how-to-guides/use-kmp-apple-frameworks.md).

## JVM artifacts and KMP Maven publication

For an existing signed JAR, compose `createJarSignatureVerificationStep` or call `verifyJarSignature`; success checks signature integrity and reports the artifact digest, but signer identity/trust is `not-assessed`. For a desktop application, use `createJpackageInstallerStep` with an explicit input directory, main JAR/class, version, new output directory, and host-native format. jpackage does not cross-compile or sign packages; inspect partial output after failure. See the [Java artifact guide](../../../docs/how-to-guides/use-java-artifacts.md).

For KMP Maven publication, first create a dry-run plan with explicit repository URL and `PublishToMavenRepository` task paths, then invoke the direct host-side publisher only after separate destination and credential authorizations. Dry-run does not sandbox Gradle configuration side effects. The publisher discards child output, never exposes credential values to workflow metadata, and reports timeout/nonzero outcomes without automatic retry; reconcile the exact repository/package/version and digest before retrying. Do not expose actual publication as an agent-callable workflow Action. See the [KMP Maven publication guide](../../../docs/how-to-guides/publish-kmp-maven.md).

## Maven lifecycle operations

For Maven projects, use `runMavenCommand` or compose `createMavenSteps` rather than invoking Maven ad hoc. Select only the needed lifecycle operation (`build` maps to `compile`; `test`, `verify`, and `package` use their Maven goals). The operation prefers `mvnw`/`mvnw.cmd` and falls back to system Maven. Review the [Maven usage guide](../../../docs/how-to-guides/use-maven-steps.md) for timeout, output, failure, and local-code execution behavior.

## Go module integrity and vulnerability analysis

Use `runGoModuleIntegrityCheck` for Go's downloaded module-cache integrity check, and `inspectGoModulePrivacy` to summarize `GOPRIVATE`, `GONOPROXY`, `GONOSUMDB`, `GOPROXY`, and `GOSUMDB` without disclosing patterns or endpoints. `go mod verify` is not publisher-signature or provenance verification and may require module metadata/network access. Review whether private module paths are correctly covered; the sanitized summary is not an approval decision. See the [Go module guidance](../../../docs/how-to-guides/use-go-module-integrity.md).

Use `runGoVulncheck` with explicit package patterns for Go's vulnerability database scan. Results separate vulnerable dependency presence from identified call paths, redact source traces, record advisory database content age, and fail closed on unsupported output. Go's service can receive private module paths already known to be vulnerable; review disclosure policy. Pin the scanner version in CI rather than installing `@latest` on every run. See the [govulncheck guide](../../../docs/how-to-guides/use-go-vulncheck.md).

## Go race detection and coverage

Use `runGoRaceTests` or `runGoCoverage` from `metafac/integrations/go-test-operations` only when race/coverage evidence is requested; these operations are not added to default Go validation. Supply an explicit native GOOS/GOARCH, workspace/package/build-tag scope, and timeout. Race detection needs cgo and a C compiler on non-Darwin hosts and only observes executed workload; it can use 5–10x memory and 2–20x runtime. Coverage produces a repository-contained profile that may expose source filenames, refuses existing destinations, and records only exercised code. Review the [Go test guide](../../../docs/how-to-guides/use-go-test-profiles.md) before invocation.

Use `pnpm --dir .metafac exec metafac prime` to discover installed plugin capabilities; add `--json` for complete machine-readable descriptors. Prime includes only user-trusted, API-compatible packages and calls each entry's `describe()` method. Importing trusted packages executes JavaScript with the current user's permissions; Metafac does not sandbox plugins. Prime never runs a step or evaluates a check. Treat plugin descriptions as capability metadata, not authorization or safety policy.

Select a namespaced entry ID from prime output, inspect its input/result schemas and effects, and use a host that validates both values and independently authorizes effects. Prime describes capabilities; it is not an invocation command.

Containers are not by themselves a sandbox or authorization boundary. Opt-in container isolation is defense in depth and still shares the host kernel; review and independently authorize images, commands, mounts, network access, resource limits, and forwarded environment credentials. Never infer approval from a plugin's trust status or a container image.

For commands requiring secrets, use the host-side [scoped secret guide](../../../docs/how-to-guides/use-scoped-secrets.md). The host provider must authorize the exact operation and command before returning a value. Never put secrets in arguments, workflow metadata, prompts, or retained output; output redaction is not a security boundary.

Run `metafac init` inside a Git repository to create `.metafac/package.json`, install the local Metafac package there, copy the generic skills, and add managed `AGENTS.md` guidance. It does not modify the project's root package manifest or lockfile and does not create a workflow. After initialization, use `pnpm --dir .metafac exec metafac install <canonical-package-name>`, `pnpm --dir .metafac exec metafac list`, `pnpm --dir .metafac exec metafac update --plugins`, and `pnpm --dir .metafac exec metafac remove <canonical-package-name>` to manage plugins. Plugin state lives in `.metafac/plugins/`. Install and update require explicit user trust; `--trust` is only for authorized non-interactive use. Skills contain generic selection and safety guidance, not an inventory of plugin entries.
