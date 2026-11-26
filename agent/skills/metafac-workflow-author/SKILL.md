---
name: metafac-workflow-author
description: Compose caller-owned Rust workflow graphs from Metafac operations when explicit sequencing is useful.
---

# Compose a caller-owned workflow

Use this skill only when a task benefits from sequencing multiple operations. Metafac provides a Rust workflow runner and reusable graph utilities, but no default workflow catalog. A direct operation is simpler when sequencing adds no value.

## Before composing

1. Read the caller repository's instructions and requirements.
2. Inspect the relevant exports in `rust/src/lib.rs` and the selected module's source.
3. Read a matching sample from the [workflow references](../../../.metafac/metafac-docs/reference/workflows/) and the [Rust library API](../../../.metafac/metafac-docs/reference/library-api.md).
4. Identify side effects, required tools, credentials, error behavior, and values that must flow between operations.

## Compose in the caller

Construct a `metafac::workflow::WorkflowDefinition` from `WorkflowStep` values. Attach `WorkflowAction` and `WorkflowCheck` handlers, use `WorkflowTransition` for routing, and describe the input/context fields with `WorkflowSchema`. Call `run_workflow` only when the caller explicitly selects the graph. The [composition guide](../../../.metafac/metafac-docs/how-to-guides/compose-workflows.md) contains a compile-checked Rust example.

Actions receive validated JSON input/context and a `WorkflowActionRuntime`; they can update run metadata through its shared `WorkflowContext`. Checks return `CheckResult` and should remain decision-only. Keep each operation independently callable and import the relevant Rust module instead of copying Metafac implementations into a graph.

Do not execute work during graph construction. Keep host setup, credentials, tool selection, and consequential-operation authorization outside the graph. `WorkflowEffect` metadata describes declared effects; it does not authorize them. Event context and persisted run records are caller-supplied evidence, not proof or permission. Define cancellation, bounded execution, and recovery behavior for uncertain effects.

## Agent tools and plugins

Consult the [capability index](../../../.metafac/metafac-docs/reference/capabilities.md) to select a Rust operation. `agent_tool_contracts` describes selected tool boundaries only; `McpToolAdapter` adapts a host-selected subset and does not supply transport, dispatch, or authorization policy. Hosts must wire every exposed operation and authorize each call.

The npm API v2 is a separate JavaScript plugin boundary hosted by Rust through Node.js. Its Zod schemas and plugin entrypoints are not imports from the Rust crate. See the [plugin API](../../../.metafac/metafac-docs/reference/plugin-api.md) when authoring or consuming npm plugins.

## Validate

Run the caller repository's Rust tests and build. Exercise compositions with injected operations and temporary repositories; do not contact live providers or use credentials in tests. Review mutations and authorize exact scope before execution.

`metafac init` installs the packaged documentation and generic skills and adds managed agent guidance; it does not add an npm dependency or create a workflow. `metafac prime` describes trusted compatible plugins; it does not execute plugin operations or workflows. Use `metafac --version` and `metafac --help` to identify the native CLI. Reusable workflows belong to the calling application.
