---
name: metafac-workflow-author
description: Compose repository-specific, team-shareable software-factory pipelines from Metafac operations.
---

# Compose a caller-owned workflow

Use this skill when a repository needs a repeatable pipeline for AI agents and teammates. Metafac is the meta-factory: its Rust operations and workflow engine are building blocks, not a default factory. Keep the finished pipeline in the target repository so it can be reviewed, versioned, and reused.

## Before composing

1. Read the target repository's instructions, build/test/lint commands, and CI gates.
2. Inspect the relevant exports in `rust/src/lib.rs` and the selected operation modules.
3. Read the [factory-building guide](../../../.metafac/metafac-docs/how-tos/build-repository-software-factory.md), [workflow references](../../../.metafac/metafac-docs/reference/workflows/), and [Rust library API](../../../.metafac/metafac-docs/reference/library-api.md).
4. Identify required tools, allowed command arguments, output limits, side effects, credentials, gates, and recovery behavior.

## Compose the shared pipeline

Construct a `metafac::workflow::WorkflowDefinition` from `WorkflowStep` values. Attach `WorkflowAction` and `WorkflowCheck` handlers, use `WorkflowTransition` for routing, and describe accepted fields with `WorkflowSchema`. Start from the compile-checked [Rust workflow example](../../../examples/workflows/compose.rs); call `run_workflow` only when the repository's host explicitly selects the graph.

Keep recurring command choices inside the factory rather than exposing a broad native CLI argument surface to each agent invocation. Use bounded operations and concise structured results where available; retain detailed logs for diagnosis instead of emitting them by default. Test success, missing tools, failing gates, and consequential side effects with injected runtimes and temporary repositories.

Actions receive validated JSON input/context and a `WorkflowActionRuntime`; they can update run metadata through its shared `WorkflowContext`. Checks return `CheckResult` and should remain decision-only. Keep each operation independently callable and import the relevant Rust module instead of copying Metafac implementations into a graph.

Do not execute work during graph construction. Keep host setup, credentials, tool selection, and consequential-operation authorization outside the graph. `WorkflowEffect` metadata describes declared effects; it does not authorize them. Event context and persisted run records are caller-supplied evidence, not proof or permission. Define cancellation, bounded execution, and recovery behavior for uncertain effects.

## Agent tools and plugins

Consult the [capability index](../../../.metafac/metafac-docs/reference/capabilities.md) to select a Rust operation. `agent_tool_contracts` describes selected tool boundaries only; `McpToolAdapter` adapts a host-selected subset and does not supply transport, dispatch, or authorization policy. Hosts must wire every exposed operation and authorize each call.

The npm API v2 is a separate JavaScript plugin boundary hosted by Rust through Node.js. Its Zod schemas and plugin entrypoints are not imports from the Rust crate. See the [plugin API](../../../.metafac/metafac-docs/reference/plugin-api.md) when authoring or consuming npm plugins.

## Validate

Run the caller repository's Rust tests and build. Exercise compositions with injected operations and temporary repositories; do not contact live providers or use credentials in tests. Review mutations and authorize exact scope before execution.

`metafac init` installs the packaged documentation and generic skills and adds managed agent guidance; it does not add an npm dependency or create a workflow. `metafac prime` describes trusted compatible plugins; it does not execute plugin operations or workflows. Use `metafac --version` and `metafac --help` to identify the native CLI. Reusable workflows belong to the calling application.
