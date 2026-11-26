# Rust library and workflow reference

Metafac's primary library and CLI are Rust. The [`metafac` crate](../../rust/src/lib.rs) exposes focused modules; callers compose operations and own authorization and workflow selection. It does not select or run a default workflow.

## Agent capability index

The [capability index](capabilities.md) maps Rust modules to tasks, effects, host/tool requirements, and authorization boundaries. The [ecosystem support scorecard](ecosystem-support.md) summarizes implementation coverage without claiming complete language or platform support. The [Rust library API](library-api.md) describes crate imports and boundaries.

## npm plugin API

The npm API v2 is a JavaScript plugin contract hosted by the Rust CLI through Node.js. It is distinct from the Rust crate API. See the [plugin API](plugin-api.md), [authoring guide](../how-to-guides/publish-plugins.md), and [migration guide](../how-to-guides/migrate-to-plugins.md) for package identity, compatibility, and runtime behavior. Plugin descriptions and effect metadata do not authorize operations; the host must validate and authorize calls independently.

## Workflow composition

Rust provides reusable workflow graph contracts and execution utilities, but applications supply and select their own graphs. There is no packaged default workflow catalog. Preview/simulation and persisted run utilities do not select a workflow or authorize effects; see the [workflow module](../../rust/src/workflow.rs), [preview module](../../rust/src/workflow_preview.rs), and [capability index](capabilities.md).

Some guides and samples describe TypeScript-only workflow adapters and graphs. Those examples remain JavaScript compositions and must not be read as Rust `metafac::workflow::steps` APIs. They do not establish Rust equivalents or an automatic workflow. See the [Rust library API](library-api.md) for the boundary.

## Rust source examples

The [direct-operation examples](../../examples/) demonstrate task-tracker authorization, host diagnostics, network probes, SSH, static analysis, system resources, and Node package-manager detection. Examples that contact a network, start a process, or mutate a remote tracker require explicit caller input; the caller remains responsible for authorization.

The [caller-owned workflow examples](../../examples/workflows/) demonstrate graph validation/preview and a source-bound issue-to-PR gate. They are opt-in application compositions, not registered workflows or default policies.

The [text-tools plugin example](../../examples/plugins/text-tools/) is JavaScript because npm API v2 is a separate plugin boundary; it is not a Rust crate example.
