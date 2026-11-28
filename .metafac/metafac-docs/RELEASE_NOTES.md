# Release notes

This project has no Git tags or published release boundaries yet. The entries below are an initial history derived from the commits available in this checkout; they describe development milestones, not versioned releases. Entries are oldest first.

The earlier CLI, history-command, and built-in workflow entries below describe historical prototypes, not supported commands. The current CLI provides `init` for repository setup plus trusted project-local plugin commands `install`, `list`, `update --plugins`, `remove`, and `prime`; `prime` describes trusted compatible capabilities but never runs operations. `init` installs Metafac under `.metafac/`, keeps plugin state in `.metafac/plugins/`, and does not configure workflows or mutate root package files. History commands remain unavailable. Workflow compositions remain caller-owned documentation samples. A globally installed `metafac` binary may come from an older installation; verify its version and commands before relying on its output.

## 2026-10-22 — Initial MVP development

- Scaffolded a TypeScript command-line application and sequential DAG workflow executor.
- Added a clean-working-tree guard and Git commit tool.
- Integrated the pi SDK with interactive model selection and streamed implementation output.
- Added a developer/reviewer feedback loop with a bounded retry count, workflow transition logs, and tests.
- Switched request and repository input to interactive prompts.

## 2026-10-23 — Workflow reliability

- Reused the selected pi model across implementation retries and reviews.
- Carried review feedback forward so each retry has the original request and outstanding feedback context.
- Added optional Beads lifecycle support: detect a Beads workspace, create a feature issue, include its ID in the commit, then close it after commit success.

## 2026-10-23 — Project documentation

- Added Diátaxis tutorials, human/agent how-to guidance, technical reference, architecture explanation, Mermaid diagrams, roadmap, and release notes.

## 2026-10-23 — Named workflow composition

- Reorganized the workflow as named, described workflows and steps with pre-execution switches, gates, actions, and post-execution gates.
- Split step declarations, pure checks, and state-changing actions into separate workflow folders; added validation and tests for skip, failure, and dependency behavior.
- Added workflow selection and graph confirmation before execution; moved feature prompt and repository path collection into Inquirer-backed workflow steps.
- Split implementation and review into separate steps and routed feedback retries through a bounded graph cycle.
- Added a persistent per-run context with step outcomes, a privacy-filtered local history capped at 100 records, and `pnpm start -- history` with manual recovery instructions.
- Checkpointed Beads and commit references; made finding creation idempotent across retries and feature-bead closure safe to retry after partial failure.
- Added role-keyed model-selection steps so generation and review can use different models.
- Restricted both reviewer sessions to read-only tools and added an explicit reconciliation prompt for rephrased findings linked to the same source bead.

## 2026-10-26 — Workflow references and documentation maintenance

- Added a linked reference catalog with dedicated workflow and step detail pages, including optional Lighthouse guidance.
- Documented proposed workflow-step categorization and static-analysis integration work in the roadmap and linked task pages.
- Updated top-level documentation navigation and agent guidance for keeping workflow references current.
- Corrected tutorial and operator-guide instructions to reflect the explicit technology checks and their stop-on-failure behavior.
- Added an explicit static-analysis workflow-step integration and examples for Java Gradle, pnpm, npm, Jest, Kotlin Gradle, and KMP Gradle.
- Organized workflow step declarations into `signal`, `triage`, `code`, and `release` lifecycle directories without changing registered workflow behavior.

## 2026-10-26 — Global CLI initialization

- Added a buildable `metafac` executable and local pnpm global-link script.
- Changed `metafac init` to add a local metafac dev dependency, install agent skills, and add repository guidance without prompting or writing workflow configuration.
- Added `metafac prime` agent context, installed workflow-authoring skill, and `metafac check <workflow.ts>` / `metafac run <workflow.ts>` for repository-local TypeScript workflows; legacy configured `metafac run` remains supported.

## Unreleased — Isolated repository setup

- Added an API Extractor compatibility report covering every exported subpath; package checks flag stale reports and potential breaking declaration removals.
- Added Go coverage summaries grouped by selected workspace and target without merging overlapping package/tag runs, plus a strict go-mutesting summary parser with no built-in score threshold.
- Added schema-validated, revisioned local work-item persistence with cross-process reload, atomic file updates, private storage defaults, and explicit single-writer/resume boundaries.
- Added a packaged, opt-in issue-to-reviewed-PR workflow template with caller-supplied operations, a required review gate, and no implicit execution.
- Added authorized, deduplicated manual, scheduled, GitHub issue, and PR-comment intake that persists normalized requests before caller dispatch.
- Added a durable local single-process queue with bounded concurrency, idempotent enqueue, worker leases, heartbeat, explicit retries, expiry recovery, and cancellation.
- Added explicit local and host-transport remote execution providers with fail-closed selection, validated remote results, and no implicit fallback.
- Added persisted human-approval suspension/resumption on work items; decisions require the exact pending revision and evidence digest, and stale requests are superseded.
- Added an append-only per-work-item JSONL journal with ordered stage, tool, evidence, and approval events, size limits, sensitive-key redaction, and local single-writer guarantees.
- Added `PullRequestMutationError` with explicit definitive-launch versus unknown outcomes for PR creation/merge; PR merges require confirmed readback and uncertain writes are never automatically retried.
- Added isolated per-work-item Git clones and constrained Docker/Podman command execution with explicit resource budgets, disabled-by-default networking, credential allowlists, and host-authorized cleanup.
- Added a read-only factory fleet projection over durable queue and work-item records, showing stages, pending approvals, stale leases, and unknown state without mutation permissions.
- Added optional Zod stage schemas for durable work items; lifecycle stages and artifact shapes are validated on creation, update, and reload.
- Added static workflow graph preview and gate-outcome simulation, reporting unreachable stages, cycles, effect metadata, and hypothetical routes without executing actions or checks.
- Added configurable, explainable change-risk categories and review-depth scoring for API, dependencies, security paths, and release paths; risk never authorizes merge.
- Added PR-linked reviewer evidence bundles with revision/fingerprint references, explicit missing/stale checks and artifacts, SHA-256s, failures, and unresolved risks.
- Added typed run-failure dispositions for code faults, environment blocks, policy denials, human handoffs, and unknown errors, each with recovery guidance and fail-closed retry semantics.
- Added deterministic issue-type suggestions and similarity-ranked duplicate candidates with rationale, confidence, explicit human-review flags, and no closure authority.
- Added source/probe-bound bug reproduction runs with expected-failure matching, bounded no-shell execution, stale-evidence detection, and human review when a failure does not reproduce.
- Documented and tested the independent reviewer role with read-only tools, scoped feedback, seeded-defect detection, and source-unchanged verification.
- Added commit-bound CI follow-up creation that rejects stale head results and requires separate host authorization before any task mutation.
- Added an exact-commit backport operation and release step that binds a new branch to an explicit target; conflicts remain halted for review and never push or merge.
- Added fail-closed execution-budget evaluation for elapsed time and caller-reported spend; missing usage blocks continuation instead of passing silently.
- Added a privacy-preserving workflow trace bridge with deterministic run/step correlation IDs and redacted lifecycle attributes for caller-owned OpenTelemetry exporters.
- Added a configurable artifact-retention planner that protects active runs, referenced artifacts, and release evidence from cleanup.
- Added a versioned agent-context manifest for declared repository files with SHA-256 freshness checks and explicit missing/stale reporting.
- Added deterministic opt-in test-impact mapping with rationale, safe fallback coverage for unknown changes, and an explicit full-suite release requirement.
- Added per-test attempt history and environment-bound flaky classification that preserves failure evidence across retry success.
- Added a GitLab pull-request read/check adapter with exact-head pipeline binding; GitLab create and merge remain explicitly unsupported.
- Added provider-neutral CI status reads for GitHub Actions and GitLab, normalized to exact-SHA checks with incomplete results kept pending.
- Added explicit remote OS/architecture worker dispatch with pre-execution identity checks and no fallback for missing or mismatched workers.

- Moved the project-local Metafac package into `.metafac/`; initialization no longer changes the project's root package manifest or lockfile.
- Isolated installed plugin manifests, lockfiles, and packages under `.metafac/plugins/`, migrating prior Metafac-managed plugin state on first access.
- Added a Rust npm plugin host for API v2 with exact SHA-512 trust identity, scoped-package lockfile handling, fresh-process Node ESM execution, Zod input/context validation that preserves raw input semantics, bounded Draft 2020-12 result validation, and lifecycle-script-disabled install/update operations.
- Kept workflow composition caller-owned; initialization creates no default pipeline.
- Added `createGradleStep(action)` for caller-selected Gradle tasks; technology-specific Gradle build and test steps now compose through it and prefer the project wrapper.
- Added fixed tool-use guidance to `metafac prime` and agent instructions: prefer bounded wrappers, keep output concise, inspect retained logs only as needed, and document new tools with skills and usage guides.
- Retained complete compiler, linter, unit-test, static-analysis, technology-command, and container-command output in temporary logs while keeping default summaries concise.
- Aligned cross-platform CI with the canonical `pnpm --dir .metafac check` test-then-lint command while retaining typecheck, build, package, and CLI checks.

- Added strict Gradle dependency and plugin verification bound to a caller-reviewed verification-metadata digest, with structured failures and change detection.
- Added read-only Gradle environment inspection for wrapper checksum configuration, system Gradle/JDK versions, and declared JVM toolchains; wrapper integrity remains explicitly unverified.
- Added read-only Gradle build diagnostics for Git-visible dependency-lockfile drift and static cache-policy hints; cache trust, write authorization, and cache-hit correctness remain unassessed.
- Added explicit Kotlin Detekt/ktlint Gradle analysis with SARIF/Checkstyle findings and separate style, analysis, and execution outcomes.
- Added Android managed-device Gradle test execution with explicit local/Test Lab device tasks, SDK and provisioning evidence, per-device skip outcomes, and checked HTML report paths.
- Changed KMP APK transfers to require explicit ADB serials and host authorization; added class/method-scoped Android instrumentation with bounded timeouts and per-device results.
- Added wrapper-aware Maven lifecycle operations for compile, test, verify, and package, with bounded execution, retained logs, caller-owned workflow steps, and Maven Wrapper use for JUnit test runs.
- Added Android APK inspection with package/version and manifest evidence, `apksigner` verification, signer certificate fingerprints, and digest checks that reject artifacts changed during inspection; signature validity is explicitly separate from publisher trust.
- Added bundletool APK-set generation from an AAB for an explicit device spec, with digest-bound artifacts and independently host-authorized signing and single-device installation.
- Added explicit cargo-deny license, source, and banned-dependency checks with optional RustSec advisories, bounded execution, locked workspaces, source-stability evidence, and OSV overlap guidance.
- Added macOS-gated KMP Apple framework/XCFramework builds with explicit Gradle task selection, actual slice/architecture digests, and separate SwiftPM ZIP/manifest packaging with checksum validation.
- Added JAR signature-integrity verification and native-host `jpackage` installer creation with digest-bound results, source-stability checks, and explicit separation from publisher trust and signing.
- Added selected KMP Gradle Maven publication planning and host-authorized publishing, with separate destination/credential approval and output-discarded secret execution.
- Added Go module-cache integrity checks and sanitized GOPRIVATE/GONOPROXY/GONOSUMDB/GOPROXY diagnostics, distinguishing cache verification from publisher identity and provenance.
- Added bounded govulncheck integration with explicit Go package/workspace scope, dependency-only versus call-path findings, sanitized advisory evidence, and vulnerability database content-age reporting.
- Added Rust Cargo package listing and locked crate verification for explicitly selected workspace members, returning manifest and temporary archive digests without provenance claims or publication.
- Added Rust release and deployment integrations for artifact signatures, SLSA provenance, SBOMs, digest-bound release manifests, registry/container publication, dependency policy and update review, reproducible builds, Kubernetes deployment, platform signing, and artifact retention; external effects require host authorization, and ambiguous outcomes are not retried.
- Added opt-in native-host Go race tests and bounded coverage-profile collection with explicit package/platform scope, profile hashing, and workload/resource caveats.
- Extended the project test adapter with Vitest unit/browser projects and explicitly scoped Playwright browser/end-to-end suites; Playwright is not auto-detected.
- Declared package exports ESM-only, removed misleading CommonJS conditions, and added packed-artifact wildcard/declaration checks plus Are the Types Wrong analysis of every concrete ESM entrypoint.
- Added locked NuGet restore with mandatory package source mappings and explicit audit sources; restore results distinguish unavailable advisory data from clean audits and report vulnerability diagnostic codes.
- Expanded package artifact validation to reuse one packed tarball for ATTW checks and isolated offline consumer installation, CLI/runtime export smoke tests, and NodeNext declaration compilation.
- Added SLSA v1 provenance generation and Cosign verification with artifact SHA-256 subjects, clean Git source commits, exact builder/build-parameter checks, pinned signer trust, and fail-closed workflow steps.
- Added bounded .NET project pack/publish operations with `.nupkg` inspection, framework/RID and file-digest evidence, plus separately host-authorized NuGet pushes that keep API keys out of arguments and output.
- Added Syft-backed SPDX and CycloneDX SBOM generation for explicit source directories, packages, binaries, and immutable container images, with generator version, scope, and digest evidence.
- Added a caller-owned GitHub Actions release sample with immutable action pins, least-privilege job permissions, and an explicitly approved protected-environment promotion gate.
- Added host-authorized Cosign signing and verification for package/blob files and digest-pinned container images, with exact keyless identity/issuer checks and bounded failure handling.
- Added host-authorized Kubernetes Deployment updates for explicit digest-pinned images, with resource-version preconditions and read-after-write readiness inspection.
- Documented provider-specific recovery after ambiguous KMP publication, Cosign signing, ADB installation, GitHub merge, and Kubernetes deployment; distinguish definitive launch failures from unknown remote outcomes.
- Added `projectWorkflowStatus` for diagnostic event-stream projections with separate previews, selected routes, blockers, persistence warnings, and no mutation permissions.
- Added optional structured workflow event context for correlation, origin, tools, authorization claims, artifacts, and redaction labels; kept it transient and separate from run-history persistence.
- Added explicit performance-budget comparisons, digest-bound package/binary size measurement, and Android Macrobenchmark median checks with host/toolchain/device variance evidence.
- Extended `metafac init` to target Codex, Claude, or Cursor instruction files while preserving user-owned text; `init --check` reports missing or modified managed guidance without writing.
- Added read-only `metafac discover` metadata inspection for plugin API/effects, integrity, maintainers, repository, publication time, deprecation, and reported npm provenance attestations; discovery does not verify provenance or grant trust.
- Expanded the maintained issue-to-reviewed-PR workflow fixture to cover cancellation, caller authorization denial, and partial mutations after failures in addition to success and review-gate rejection.

## 2026-11-19 — Shared agent check pipeline

- Added one project-owned gate definition for fast local checks and the full cross-platform CI pipeline, with explicit pass, fail, and not-run status output.
- Expanded typechecking to caller-facing examples, evaluation code, and check scripts; fixed the documented workflow start field and added a packaged, checked Node package-manager sample.
- Aligned validation tool schemas and offline fixtures with actual test scopes, caller-selected coverage policy, executed-check evidence, and explicit `no-checks` outcomes.
- Added an explicitly labeled offline fixture/grader CI gate; required-validation and denied-authorization transcripts now exercise shipped MCP schemas and adapter routing, with negative transcripts checked by the graders.
- Bound the issue-to-reviewed-PR sample's publication gate to configured project checks and current source fingerprints from both reviews; its offline fixture covers missing checks, stale evidence, and host-authorization denial.
- Checkpointed bounded per-check validation evidence as work progresses; interrupted runs retain passed, failed, not-run, and not-configured statuses, source scope, applied policy, and Lighthouse results without marking partial checks validated.
