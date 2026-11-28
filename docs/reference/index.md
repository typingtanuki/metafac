---

id: "index"
title: "Metafac building blocks and workflow reference"
revision: 5
trailingNewlines: 0
description: "Maps Metafac Rust building blocks and workflow contracts for agents designing repository-specific, team-shared software factories."
quadrant: reference
---

# Metafac building blocks and workflow reference

Metafac is a meta-factory: this reference helps an agent select Rust building blocks for a repository-specific software factory. The target repository owns and versions its pipeline, including fixed command choices, gates, and host invocation. Prefer a narrow operation for recurring checks to constrain behavior and output; use native tools as explicit fallbacks when no operation fits. The current CLI does not generate or run a default factory.

Metafac's primary library and CLI are Rust. The [`metafac` crate](../../rust/src/lib.rs) exposes focused modules; callers compose operations and own authorization and workflow selection. It does not select or run a default workflow.

## Agent capability index

The [capability index](capabilities.md) maps Rust modules to tasks, effects, host/tool requirements, and authorization boundaries. The [ecosystem support scorecard](ecosystem-support.md) summarizes implementation coverage without claiming complete language or platform support. The [Rust library API](library-api.md) describes crate imports and boundaries.

The [capability index](capabilities.md) also links focused Rust APIs for [factory policy](../../rust/src/factory_policy.rs), [coverage evidence](../../rust/src/coverage_evidence.rs), [agent context snapshots](../../rust/src/agent_context.rs), [Gradle build diagnostics](../../rust/src/gradle_build_diagnostics.rs), [platform workers](../../rust/src/platform_workers.rs), and [bug reproduction](../../rust/src/bug_reproduction.rs).

## npm plugin API

The npm API v2 is a JavaScript plugin contract hosted by the Rust CLI through Node.js. It is distinct from the Rust crate API. See the [plugin API](plugin-api.md), [authoring guide](../how-tos/publish-plugins.md), and [migration guide](../how-tos/migrate-to-plugins.md) for package identity, compatibility, and runtime behavior. Plugin descriptions and effect metadata do not authorize operations; the host must validate and authorize calls independently.

## Workflow composition

Rust provides reusable workflow graph contracts and execution utilities, but applications supply and select their own graphs. There is no packaged default workflow catalog. Preview/simulation and persisted run utilities do not select a workflow or authorize effects; see the [workflow module](../../rust/src/workflow.rs), [preview module](../../rust/src/workflow_preview.rs), and [capability index](capabilities.md).

Workflow utility guides cover [stale-SHA-bound CI failure follow-up](../how-tos/use-commit-bound-ci-feedback.md), [privacy-limited trace export](../how-tos/export-workflow-traces.md), and [flaky-test history](../how-tos/track-flaky-tests.md). These are Rust operations; callers compose them into their own `WorkflowAction` or `WorkflowCheck` where appropriate, without a built-in step adapter.

Some legacy guide material may describe TypeScript workflow adapters; those do not exist in the Rust crate and must not be read as Rust `metafac::workflow::steps` APIs. See the [Rust library API](library-api.md) for this boundary.

## Rust source examples

The [direct-operation examples](../../examples/) demonstrate task-tracker authorization, host diagnostics, network probes, SSH, static analysis, system resources, and Node package-manager detection. Examples that contact a network, start a process, or mutate a remote tracker require explicit caller input; the caller remains responsible for authorization.

The [caller-owned workflow examples](../../examples/workflows/) demonstrate graph validation/preview and a source-bound issue-to-PR gate. They are opt-in application compositions, not registered workflows or default policies.

The [text-tools plugin example](../../examples/plugins/text-tools/) is JavaScript because npm API v2 is a separate plugin boundary; it is not a Rust crate example.
