---

id: "compose-workflows"
title: "Compose workflows from utilities"
revision: 2
trailingNewlines: 1
description: "How-to for Compose workflows from utilities; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Compose workflows from utilities

Use this guide when an LLM needs to sequence Metafac utilities for one task. Metafac ships no workflow catalog or executable CLI. Workflow compositions belong to the calling agent's project; these docs contain reference samples.

The Rust crate exposes direct utilities and a caller-owned workflow graph API. Build graphs from the real exports in `metafac::workflow`; do not copy utility implementations into the caller. The graph remains caller-owned—Metafac does not provide a default workflow.

## Define a graph

Start from the compile-checked [Rust workflow example](../../examples/workflows/compose.rs). It creates two steps, attaches actions that record caller-provided project context in workflow metadata, connects the graph, validates it, and previews/simulates the route. The example is caller-owned and is not run by graph construction.

Every `WorkflowStep` needs an action or gate/switch contract to be executable. A `WorkflowAction` receives validated JSON input/context and `WorkflowActionRuntime`; a `WorkflowCheck` returns `CheckResult`. `WorkflowSchema` describes the properties accepted by each handler. Keep host credentials, tool selection, authorization, and external side effects outside graph construction.

`run_workflow` accepts a validated `WorkflowDefinition`, JSON input, and `WorkflowRunOptions`. Call it only when the host explicitly selects the graph.


## Preview and simulate without execution

`metafac::workflow_preview::preview_workflow` validates and summarizes the graph: steps, gates, declared effects, routes, unreachable nodes, cycles, and the execution limit. `simulate_workflow` follows a route using caller-supplied Boolean outcomes keyed by branch-check ID. Neither function invokes actions or checks.

The compile-checked example demonstrates both calls on a linear graph. For branch graphs, supply only outcomes produced by the caller's trusted evaluation. Missing outcomes return `NeedsGateOutcome`; simulation is not proof that a check will pass or that an execution is authorized.

## Define actions and checks

Attach explicit `WorkflowAction` and `WorkflowCheck` handlers to steps when a graph needs executable work or decision gates. Actions receive validated JSON input/context and a `WorkflowActionRuntime`; checks return `CheckResult`. Keep each operation independently callable, inject external runtimes for tests, and keep host credentials, authorization, side effects, and recovery outside graph construction.

`WorkflowSchema` declares properties for the runner's input/context contract. Validate the graph before execution, and use `run_workflow` only after the caller selects it. Graph construction and preview do not run handlers.

## Execution and authorization boundaries

The Rust runner executes the selected graph; it does not grant permission for declared effects. The caller must authorize consequential operations, choose allowed tools, define cancellation and recovery behavior, and control any emitted or retained diagnostics. Do not put secrets or personal data in workflow input or metadata.

Run persistence and status/evidence helpers are diagnostic support, not an audit ledger or proof of external side effects. Review the [library API](../reference/library-api.md) and the individual module contracts before relying on persistence, queueing, budgets, or retention behavior.

## Persist run status

`WorkflowRunOptions::default()` uses `SystemWorkflowRunPersistence` with `PersistenceFailurePolicy::BestEffort`. A persistence failure emits a `PersistenceWarning`, disables further writes for that run, and does not stop workflow execution. Set `persistence_failure_policy` to `Required` when the caller must reject a run after a failed write; the runner cannot roll back an action that already performed an external effect.

Set `persistence` to `None` to disable the system store or provide a caller-owned `WorkflowRunPersistence`. Persisted values are diagnostic records, not an audit ledger, authorization grant, or exactly-once checkpoint. Keep secrets and personal data out of workflow metadata.

## Reuse and verify

The [Rust graph example](../../examples/workflows/compose.rs) compiles as a Cargo example and demonstrates validation, preview, and non-executing route simulation. The workflow reference pages are caller-owned designs, not packaged workflows or default policies.

Run `cargo test --locked --all-targets` and `cargo run --locked --example compose`. Add focused Rust tests for branch routing, invalid graphs, handler failures, and any caller-specific side effects. Inject command/network boundaries and use temporary repositories; never contact live providers or use credentials in tests.

## Rules

- Keep each step cohesive and name its purpose.
- Put side effects in actions and read-only decisions in checks.
- Ensure metadata producers precede consumers on every reachable path.
- Keep workflow construction side-effect-free.
- Independently authorize every consequential operation.
