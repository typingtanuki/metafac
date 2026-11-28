---

id: "compose-workflows"
title: "Build a team-shareable software-factory pipeline"
revision: 4
trailingNewlines: 0
description: "Shows how to compose a repository-owned, version-controlled Rust pipeline from Metafac operations, with fixed choices, concise outputs, explicit gates, testing, and authorization boundaries."
quadrant: how_to
---

# Build a team-shareable software-factory pipeline

Use this guide when a repository needs a repeatable build, test, lint, review, or release pipeline for agents and teammates. Metafac is the meta-factory: it supplies Rust operations and a workflow graph API; the target repository owns the factory implementation and policy. Keep that implementation in version control so everyone uses the same reviewed behavior.

A good factory pipeline makes the common path easier than ad hoc shell commands. It limits each operation to known commands and arguments, defines gates explicitly, and returns concise status/evidence while retaining detailed output for diagnosis where supported. Do not expose arbitrary native CLI flags when the team intends to standardize that choice. Use a native tool as an explicit fallback when Metafac has no suitable operation.

## Inspect and choose the factory contract

1. Read the target repository's agent instructions, manifests, CI configuration, and existing build/test/lint commands. Reuse the checks that the team already relies on; do not invent a parallel definition of success.
2. Consult the [capability index](../reference/capabilities.md) and selected module docs. Prefer the narrowest Metafac operation that standardizes the needed command, arguments, timeout, and result shape.
3. Define the pipeline's small input contract, ordered stages, required gates, failure behavior, and the concise result the agent needs. Keep detailed logs out of normal output when the selected operation supports log retention.
4. Identify effects, credentials, external dependencies, and recovery needs before wiring actions. A wrapper or declared `WorkflowEffect` is not authorization.

## Compose in Rust

Start from the compile-checked [Rust workflow example](../../examples/workflows/compose.rs). Construct a `WorkflowDefinition` from `WorkflowStep` values, attach `WorkflowAction` and `WorkflowCheck` handlers, use `WorkflowTransition` for routing, and describe accepted fields with `WorkflowSchema`.

Every executable step needs an action or a gate/switch contract. Actions receive validated JSON input/context and `WorkflowActionRuntime`; checks return `CheckResult` and should remain decision-only. Keep graph construction free of work. `preview_workflow` validates and summarizes the graph; `simulate_workflow` explores a route from supplied outcomes but invokes no actions or checks. Call `run_workflow` only when the project's host deliberately selects the factory.

## Persist run status

`WorkflowRunOptions::default()` uses `SystemWorkflowRunPersistence` with `PersistenceFailurePolicy::BestEffort`. A persistence failure emits a `PersistenceWarning`, disables further writes for that run, and does not stop workflow execution. Set `persistence_failure_policy` to `Required` when the caller must reject a run after a failed write; the runner cannot roll back an action that already performed an external effect.

Set `persistence` to `None` to disable the system store or provide a caller-owned `WorkflowRunPersistence`. Persisted values are diagnostic records, not an audit ledger, authorization grant, or exactly-once checkpoint. Keep secrets and personal data out of workflow metadata.

## Make the factory team-shareable

Keep the graph, command policy, and tests in `.metafac/` or another project-owned source location. Make command selection and arguments fixed for standard stages; add only parameters the team intentionally supports. Version and review changes to the pipeline with the repository. Test successful and failed checks, missing tools, and relevant failure/recovery paths with injected operations and temporary repositories. Verify the documented invocation against the target host.

Metafac currently provides no universal factory catalog, automatic repository-to-pipeline generator, or `metafac factory run` command. A caller-owned application or agent host integrates and invokes the graph. `metafac init` installs docs and agent guidance; it does not create a factory. The [workflow references](../reference/workflows.md) are examples, not runnable presets.

## Authorization and recovery

The host chooses exposed operations and must authorize every consequential call. Keep credentials outside graph inputs, metadata, prompts, and retained output. A workflow graph does not grant permission, isolate project code, or guarantee exactly-once effects. Define cancellation, bounded execution, and inspect-before-retry recovery for uncertain writes. Use injected runtimes in tests; do not contact live providers or use production credentials.
