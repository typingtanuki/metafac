---

id: "add-a-workflow-step"
title: "Add a workflow step"
revision: 2
trailingNewlines: 1
description: "How-to for Add a workflow step; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Add a workflow step

Use this guide when a caller-owned Rust workflow needs another graph node. The Rust contracts live in `metafac::workflow`; they do not provide a default workflow or built-in sample catalog.

## Add the node

Create a `WorkflowStep` with a unique name and description, attach at least one action or gate/switch contract, and connect it by name using `WorkflowTransition`. Update the graph's `steps` and `start_step` together when adding the entry node. Use the [compile-checked Rust example](../../examples/workflows/compose.rs) as the valid construction pattern.

Keep operation code independently callable and inject external command/network boundaries so tests do not require live services. `WorkflowEffect` is descriptive metadata, not authorization.

## Verify

Run `cargo test --locked --all-targets` and `cargo run --locked --example compose`. Add tests for invalid transitions, branch outcomes, and caller-specific action/check behavior.

Validation rejects duplicate/empty names, missing targets, unreachable nodes, and invalid cycle limits. Preview and simulation do not execute action/check handlers. The host remains responsible for operation selection, credentials, authorization, cancellation, diagnostics, and recovery.
