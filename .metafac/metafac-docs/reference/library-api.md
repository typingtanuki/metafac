---

id: "library-api"
title: "Library API"
revision: 3
trailingNewlines: 0
description: "Reference for Library API and its current contract, requirements, and limits."
quadrant: reference
---

# Library API

Metafac's primary library and CLI are Rust. The Cargo package and crate are named `metafac`; the binary entry point delegates to `metafac::cli::run()`. Public modules are declared in [`rust/src/lib.rs`](../../rust/src/lib.rs), and implementations under [`rust/src`](../../rust/src). Import operations through canonical crate paths such as `metafac::system_resources` or `metafac::workflow_preview`. A public module is not necessarily an agent-callable tool: tool contracts cover a selected subset, and callers remain responsible for wiring, authorization, runtime requirements, and output handling.

The Rust CLI entry point is [`rust/src/main.rs`](../../rust/src/main.rs), with command behavior in [`rust/src/cli.rs`](../../rust/src/cli.rs). For the verified public module index and effects, see [Capabilities](capabilities.md).

## Reusable operations and workflows

Rust modules expose focused operations for repository and host inspection, language tooling, platform builds, dependency and artifact evidence, trackers, publication, signing, deployment, and related tasks. Source links in the [capability index](capabilities.md) point to the exported modules. Functions may invoke local tools or external providers; inspect the individual module contract for exact inputs, errors, and required tools.

Additional focused APIs include [`factory_policy`](../../rust/src/factory_policy.rs) for versioned parsing and validated callback gating; [`coverage_evidence`](../../rust/src/coverage_evidence.rs) and [`agent_context`](../../rust/src/agent_context.rs) for source-bound LCOV and explicitly selected context snapshots; [`gradle_build_diagnostics`](../../rust/src/gradle_build_diagnostics.rs) for bounded static lockfile/cache inspection; [`platform_workers`](../../rust/src/platform_workers.rs) for exact-target dispatch through a caller-implemented provider; and [`bug_reproduction`](../../rust/src/bug_reproduction.rs) for shell-free probe execution and evidence outcomes. These operations do not replace caller authorization; in particular, provider transport, worker credentials/isolation, and authorization of untrusted project code remain host responsibilities.

The Rust [`workflow`](../../rust/src/workflow.rs) module defines caller-supplied graph contracts, validation and execution. Supporting modules provide previews, status projections, persistence, queueing, work-item state, budgets, and related utilities. These are reusable building blocks, not a packaged default workflow catalog: the caller constructs and selects its graph. Preview/simulation are non-executing analysis; workflow execution does not itself grant permission to perform effects. Applications must authorize consequential operations independently and define recovery behavior for uncertain outcomes.

Older reference samples and how-to guides may contain JavaScript workflow graphs, root-package utility imports, or step adapters from the removed TypeScript implementation. They are not supported current APIs and do not imply corresponding Rust `WorkflowAction`/`WorkflowCheck` adapters. The separate npm API v2 plugin contract remains supported but does not provide root workflow step paths; see the [plugin API reference](plugin-api.md).

## Agent tools and MCP

[`metafac::agent_tools`](../../rust/src/agent_tools.rs) exposes `agent_tool_contracts`, `agent_tool_contract`, `validate_agent_tool_value`, `validate_json_schema`, and `create_capability_registry`. This is a selected set of tool-boundary contracts, not a complete registry of Rust exports, a dispatcher, or a permission grant. Its schema validation supports the static subset used by those contracts, not arbitrary JSON Schema.

[`metafac::mcp_adapter`](../../rust/src/mcp_adapter.rs) provides host-wired MCP tool adaptation, not a server or transport. The host selects tools and provides authorization and execution callbacks; calls are validated and authorization is evaluated per call. Authorization metadata is descriptive and does not grant permission. Hosts must control/redact sensitive error text.

## npm plugin boundary

The npm API v2 remains a JavaScript plugin contract, not Metafac's primary library API. Rust's [`metafac::plugins`](../../rust/src/plugins.rs) module hosts those npm packages through Node.js; its manager/runtime, trust, validation, and process boundaries are described in the [plugin API reference](plugin-api.md#rust-host-bridge). This bridge requires Node and plugin dependencies and is not a sandbox. Do not confuse JavaScript package subpaths such as `metafac/integrations/*`, `metafac/workflow/*`, or `metafac/plugins` with Rust module paths.

See the [plugin API](plugin-api.md) and [plugin authoring guide](../how-tos/publish-plugins.md) for package authorship and API v2 compatibility. Plugins do not replace Rust library operations or provide an automatic default workflow.
