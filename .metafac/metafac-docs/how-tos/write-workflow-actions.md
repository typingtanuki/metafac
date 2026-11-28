---

id: "write-workflow-actions"
title: "Write a workflow action"
revision: 2
trailingNewlines: 1
description: "How-to for Write a workflow action; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Write a workflow action

**Use this guide when:** a workflow needs to perform work, call an external system, or record a result in run context.

## Rust workflow actions

The public Rust workflow engine is `metafac::workflow`, which exposes caller-owned `WorkflowDefinition`, `WorkflowAction`, `WorkflowCheck`, and `WorkflowStep` values and `run_workflow`. It does not provide the TypeScript `Action`/Zod authoring interface, generated agent-facing schemas, or the `run(input, context, runtime?)` contract shown in older examples. Build Rust actions against `WorkflowAction` and compose them into a `WorkflowDefinition`; do not copy TypeScript imports or assume a Rust adapter exists for a TypeScript integration. See [`rust/src/workflow.rs`](../../rust/src/workflow.rs) for the public contracts and signatures.

For an operation without an equivalent in the Rust crate, retain its execution at the host boundary rather than inventing a Rust API or delegating authorization to workflow input. Preserve effect authorization and credentials in the caller.

## Test and validate

Inject or fake external commands so tests do not contact live hosts or mutate user data. Test workflow actions for success, invalid input, command failure, and partial side effects where relevant.

## Caller-owned operations and security

Keep credentials and effect authorization at the outer caller boundary. Do not log credentials or untrusted command output that could contain secrets. For irreversible operations, preserve checkpoint and recovery behavior; a failed response does not prove the side effect did not happen. Throw a sanitized error instead of catching a failure and returning normally.

Actions that only inspect a condition should be modeled as `WorkflowCheck`s. Persisting arbitrary results in run history can leak secrets; use only metadata appropriate for persisted workflow state.
