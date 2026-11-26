# Library API

Metafac exposes TypeScript library subpaths and a CLI for managing project-local plugin packages and generating capability context. Its library exports are `metafac/integrations/*`, `metafac/workflow/*`, and `metafac/plugins`. `metafac prime` loads trusted, compatible packages and calls `describe()`; it never runs an operation. See the [plugin-system roadmap](../PLUGIN_SYSTEM_ROADMAP.md).

## Rust crate

The migration target is the root Cargo package in [`Cargo.toml`](../../Cargo.toml), with crate exports in [`rust/src/lib.rs`](../../rust/src/lib.rs). Workflow graphs remain caller-owned; the Rust runner does not discover or select an application workflow. [`workflow.rs`](../../rust/src/workflow.rs) defines graph contracts, validation, execution, events, and default durable run persistence. Supporting workflow modules cover [safe previews and simulations](../../rust/src/workflow_preview.rs), [diagnostic presentation and event projections](../../rust/src/workflow_presentation.rs), [metrics](../../rust/src/workflow_metrics.rs), [budgets](../../rust/src/workflow_budget.rs), [run history](../../rust/src/workflow_run_store.rs), [work-item journal](../../rust/src/work_item_journal.rs), [work items and approvals](../../rust/src/workflow_work_items.rs), [durable queue and leases](../../rust/src/workflow_queue.rs), and the [non-authoritative fleet view](../../rust/src/workflow_fleet.rs). These modules preserve caller-owned validators and do not grant authorization or guarantee exactly-once external effects.

Rust integration entry points in [`rust/src/lib.rs`](../../rust/src/lib.rs) cover command output, project validation, compilers, containers, linters, Git, static/security analysis, source snapshots, unit tests, GitHub context, pull requests, CI status, task trackers, execution providers, SSH, host/network diagnostics, system resources, Go modules/tests/vulnerability analysis, Cargo package verification, .NET/NuGet, Java/Maven and Gradle, Kotlin Multiplatform, Android, Node package scripts, artifact signatures, SLSA provenance, SBOMs, release/evidence manifests, dependency policy and update plans, registry/container publication, reproducible builds, platform signing, Kubernetes deployment, agent-tool contracts, and host-wired MCP handlers. These APIs accept injected runners or clients for deterministic testing; they do not select workflows or grant permissions.

Release and deployment integrations bind effects to pinned artifact digests and require caller-owned authorization. Ambiguous publish or deploy outcomes are not retried; timed-out callbacks may still finish in the background, so reconcile the destination before retrying. Hosts remain responsible for independently authorizing effects and for supplying bounded command runners.

The TypeScript API remains the current published package API while migration beads are in progress; the Rust crate is not yet a substitute package release.


See the [agent capability index](capabilities.md) for task-oriented entry points, input/result summaries, side effects, and credential requirements, and the [plugin API](plugin-api.md) for third-party plugin authoring.
`agentToolContracts` is a selected set of tool-boundary schemas, not a complete registry or dispatcher for every integration. Hosts must wire operations, enforce authorization, and validate results; its effect and credential metadata are hints, not grants.

The Rust `agent_tools` module exports `agent_tool_contracts`, `agent_tool_contract`, `validate_agent_tool_value`, `validate_json_schema`, and `create_capability_registry`. Its schema validator intentionally supports the static agent-tool contract subset, not arbitrary JSON Schema. `mcp_adapter::McpToolAdapter` exposes only host-selected tools, validates before authorization, invokes host policy on each call, and returns MCP-compatible success/error results. `McpToolAuthorization.operation_effect` carries the mapped effect where a contract declares one. Execution callback error text is returned to the model; host dispatchers must redact credentials and sensitive diagnostics. The adapter provides handlers, not a server, transport, dispatcher, or permission grant; see the [MCP adapter guide](../how-to-guides/use-mcp-adapter.md).

The Rust `plugins` module exports `PluginManager`/`PluginManagerConfig`, `NpmRunner`/`SystemNpmRunner`, `PluginRuntime`/`NodeEsmRuntime`, `validate_plugin_package`, `parse_plugin_spec`, `resolve_registry_metadata`, `read_plugin_state`, `invoke_authorized`, and prime report builders/renderers. It hosts npm API v2 through Node.js, disables install lifecycle scripts, and binds user trust to package name, version, and SHA-512 integrity. Each describe/validation/invocation launches a fresh process; the authorized-call helper uses Zod `safeParse` but passes original JSON values (no transforms/defaults), Rust Draft 2020-12 validates results, and module globals do not persist. Raw `PluginRuntime::invoke` does not validate, verify trust, or authorize. The default process timeout is five minutes (`NodeEsmRuntime::with_timeout_ms` configures it); supplied runtime contexts receive a timeout-driven `AbortSignal`, not caller-driven cancellation. This is not a sandbox or MCP server.

## Use a focused integration

Import only the operation needed by the agent task:

```ts
import { getDiskUsage } from "metafac/integrations/system-resources";

const usage = await getDiskUsage(process.cwd());
```

Integrations return typed data and own process/API details. Review each module's options and error behavior before invoking effects. Credential-bearing integrations use operator-controlled environment variables and documented trust boundaries. `runSecretCommand` injects only host-authorized, explicitly named secrets into a child environment and discards child output; it is not an agent tool or workflow Action.

Workflow types, steps, actions, checks, and `runWorkflow` support caller-owned graphs when operations require explicit ordering, state, or conditional transitions. See [Compose workflows from utilities](../how-to-guides/compose-workflows.md) for a runnable graph sample and the [feature](workflows/feature-workflows.md) and [closed-bead review](workflows/review-closed-bead.md) composition samples.
Action failures may use `AgentFailureError` from `metafac/integrations/process-diagnostics` with `test-failure`, `tool-not-found`, `timeout`, `malformed-output`, or `authorization-denied`. The workflow runner preserves that classification on `step.failed` events and persisted step records; command diagnostics retain their bounded, redacted excerpt and full-log reference.

`projectWorkflowStatus` in `metafac/workflow/presentation` reduces one event stream to diagnostic state and evidence. It never grants permission to retry or mutate; see the [workflow status projection guide](../how-to-guides/project-workflow-status.md).

`metafac/workflow/preview` exposes static `previewWorkflow` and `simulateWorkflow` analysis. Preview identifies unreachable stages, gate names, action effect declarations, and cycles; simulation follows only caller-supplied outcomes. Neither invokes workflow gates or actions, and neither predicts actual execution results.

`metafac/workflow/review-risk` provides explainable path-pattern scoring for API, dependency, security, and release changes, returning a configurable review depth. It is a caller-input heuristic, does not establish a complete diff or semantic risk, and never grants merge permission. See the [review risk guide](../how-to-guides/use-review-risk-policy.md).

`metafac/workflow/reviewer-evidence` renders caller-provided source/check/artifact details into a PR-linked Markdown report. Missing expected checks/artifacts and stale source fingerprints are explicit. This does not authenticate or collect evidence; hosts remain responsible for linking checks and digests to the exact revision. See the [reviewer evidence guide](../how-to-guides/create-reviewer-evidence.md).

`metafac/workflow/failure-taxonomy` maps explicit operation errors to actionable code failures, blocked environment/policy outcomes, human handoff, or fail-closed unknown status. It provides recovery guidance but does not authorize retries; see the [failure guide](../how-to-guides/classify-run-failures.md).

`metafac/workflow/issue-triage` uses transparent keyword rules and Jaccard token overlap to suggest issue categories and duplicate candidates with evidence/confidence. It does not query or mutate trackers; duplicate decisions and closure stay behind host policy and human review. See the [issue triage guide](../how-to-guides/use-issue-triage.md).

`metafac/workflow/bug-reproduction` runs a caller-reviewed probe with an explicit command, timeout, and expected failure signature. It binds the result to probe/source fingerprints and requires human review when the report is not reproduced or becomes stale. The command is not sandboxed and is never generated automatically; see the [reproduction guide](../how-to-guides/run-bug-reproduction.md).

`metafac/workflow/ci-feedback` creates follow-up work only from failure results whose checked and current head SHAs match the expected SHA, and only after separate host authorization. Stale, pending, and successful results are non-mutating. It does not rerun CI or grant merge permission; see the [CI feedback guide](../how-to-guides/use-commit-bound-ci-feedback.md).

`runWorkflow` accepts an optional `eventContext` in `WorkflowRunOptions`; the immutable context is copied onto emitted `WorkflowRunEvent` values. It can carry correlation/origin labels, tool versions, authorization-decision records, artifact IDs, and redaction labels. These are caller-provided context only, not proof, authorization, or persisted audit history.

`metafac/integrations/performance-budgets` compares explicit benchmark/resource metrics and measures repository-contained artifact sizes. Android Macrobenchmark reports are parsed by explicit benchmark and metric selectors; host, toolchain, and device variance is returned for caller policy. The API does not run benchmarks or make environment differences pass/fail decisions; see the [budget guide](../how-to-guides/use-performance-budgets.md).

`metafac/integrations/gradle-build-diagnostics` reports Git-visible Gradle lockfile changes and bounded static cache-configuration hints. It does not evaluate Gradle or establish lockfile semantic freshness, cache trust, write authorization, or cached-output correctness; see the [diagnostics guide](../how-to-guides/inspect-gradle-build-diagnostics.md).

Plugin steps/checks are regular TypeScript operations with serializable inputs and structured results; their optional workflow adapters do not own the underlying behavior. See the [plugin API reference](plugin-api.md).

`metafac/workflow/work-items` provides `createWorkItem`, `readWorkItem`, `updateWorkItem`, `requestWorkItemApproval`, and `decideWorkItemApproval` for schema-validated JSON work state that survives process restarts. Approval requests persist a pause, evidence digest, and exact work-item revision; stale/mismatched decisions fail, approvals resume as active, and rejections fail the item. This is not an automatic graph-resume engine; reviewer identity and authorization belong to the host. See the [work-item guide](../how-to-guides/use-work-items.md) for storage, revision, privacy, and single-writer limits.

`metafac/workflow/intake` accepts manual/scheduled requests and issue-opened or PR-comment GitHub webhooks into the durable work-item store. The host must verify webhook signatures and independently authorize the normalized request before dispatch. See the [factory intake guide](../how-to-guides/use-factory-intake.md).

`metafac/workflow/queue` provides a durable single-process scheduler with bounded leases, retries, and cancellation requests. It fences queue state updates by lease token but cannot stop an expired worker or make external effects exactly once. See the [queue guide](../how-to-guides/use-factory-queue.md).

`metafac/workflow/run-journal` provides append-only, per-work-item JSONL events for stage transitions, tool invocations, evidence references, and approval events. Appends are fsynced, bounded, validated on read, and redact sensitive-keyed values. The API does not observe workflow execution automatically and is not tamper-proof; use one writer process per work item. See the [run journal guide](../how-to-guides/use-run-journal.md).

`metafac/integrations/execution-providers` exposes explicit local and host-transport remote execution providers plus `selectExecutionProvider`. Missing or unreachable selected providers fail clearly; no alternate provider is selected automatically. The remote transport, authentication, worker isolation, and output retention belong to the host. See the [execution provider guide](../how-to-guides/use-execution-providers.md).

`metafac/integrations/work-item-workspaces` creates separate UUID-keyed Git clones and runs commands in a constrained Docker/Podman sandbox. Resource limits, network access, and credential names are explicit; the workspace is the only writable host mount. Removal requires a host authorization callback and discards that item's uncommitted clone. This is defense in depth, not a VM boundary. See the [isolated workspace guide](../how-to-guides/use-isolated-workspaces.md).

`metafac/workflow/fleet` provides `readFactoryFleet`, a read-only projection that joins the queue snapshot with validated persisted work items. It labels expired leases and missing state as unknown, surfaces pending approvals and stage, and never mutates queue/work-item data or grants execution permission. See the [factory queue guide](../how-to-guides/use-factory-queue.md).

A direct integration call is preferable when sequencing adds no useful behavior. Graphs are never selected or executed automatically.

## Testing integrations

External operations accept runtime adapters where appropriate. Use injected command/request functions and temporary repositories to test behavior without live credentials or remote services. Run the consumer project's typecheck and tests after composing a workflow.

## Package exports and declarations

Metafac is an ESM-only package. Import its `metafac/integrations/*`, `metafac/workflow/*`, or `metafac/plugins` entrypoints; CommonJS `require()` is not exported. The `types` condition precedes `import`, and wildcard entrypoints resolve to generated `.d.ts` and `.js` files.

`pnpm build` emits runtime files and declarations into `dist/`. `pnpm check:package` runs `npm pack` once and reuses that tarball for package-content checks, Are the Types Wrong analysis of every public entrypoint, and installation into an isolated offline consumer fixture. The fixture runs the installed CLI, imports representative integration/workflow subpaths, and typechecks consumer imports in NodeNext mode. It also validates every concrete wildcard target and declaration in the artifact. The `esm-only` type profile checks ESM and bundler resolution while intentionally excluding CommonJS consumers. See Node's [conditional exports](https://nodejs.org/api/packages.html#conditional-exports) for the package-resolution contract.

`pnpm check:api` rebuilds declarations and checks a tracked API Extractor report against every concrete package export. API Extractor takes one entrypoint per report, so the generator creates one synthetic declaration entrypoint with a distinct namespace for each resolved subpath; `api-reports/public-api-manifest.json` maps those names back to exact package imports. Removed subpaths or declarations are flagged as potentially breaking, while any report change requires review. Run `pnpm api:report` to update the report, inspect the declaration diff, and commit it with the API change. `pnpm check:package` also runs this compatibility check. See the [API Extractor entrypoint contract](https://api-extractor.com/pages/configs/api-extractor_json/#mainentrypointfilepath) and [API report guidance](https://api-extractor.com/pages/setup/configure_api_report/).
