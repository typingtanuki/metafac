---

id: "architecture"
title: "Metafac: a meta-factory for agent software factories"
revision: 3
trailingNewlines: 0
description: "Explains how Metafac's Rust building blocks and agent guidance help teams create repository-specific, low-noise software-factory pipelines, and distinguishes that goal from the current implementation."
quadrant: explanation
---

# Metafac: a meta-factory for agent software factories

Metafac is a meta-factory for AI-agent software factories. Its goal is to help an agent inspect a repository and assemble a team-shareable pipeline from reviewed operations, workflow building blocks, and authoring rules.

A repository software factory is the team's version-controlled path for recurring work such as build, test, lint, review, and release checks. It narrows command and configuration choices, applies explicit gates, and returns concise results rather than spending agent context on raw tool output. Detailed logs remain available for diagnosis where an operation supports them. Native tools remain valid fallbacks when no suitable operation exists.

## Two layers

- **Metafac, the meta-factory:** a Rust library of bounded repository operations, a generic workflow graph API, agent-facing rules and skills, and a native CLI for setup and plugin lifecycle. Agents use these pieces to design a factory for a specific repository.
- **The repository's software factory:** project-owned workflow code and policy, checked into that repository and reviewed like other code. It fixes the project's allowed operations, arguments, gates, and result handling so agents and teammates use the same contract.

## System context

```mermaid
flowchart LR
    Agent["AI agent"] -->|inspects repository and composes pipeline| Meta["Metafac meta-factory<br/>Rust operations, graph API, rules"]
    Meta -->|building blocks and guidance| Factory["Repository-owned software factory<br/>versioned pipeline and policy"]
    Team["Repository team"] -->|reviews and versions| Factory
    Factory -->|fixed, scoped operations| Tools["Build / test / lint / repository tools"]
    Tools -->|concise result; retained detail where available| Factory
    Factory -->|consistent run contract| Agent
```

## What exists today

The Rust crate exposes direct operations and a caller-owned `WorkflowDefinition` runner. The CLI initializes agent guidance and documentation and manages trusted npm plugins; plugins are a separate JavaScript API v2 boundary. The [composition guide](../how-tos/compose-workflows.md) shows how to connect operations, and the [factory-building guide](../how-tos/build-repository-software-factory.md) explains the repository workflow.

The current CLI does not inspect a repository and generate a factory, offer a universal project pipeline, or run a repository-specific graph. The graph, project policy, and invocation belong to the target repository and its host. Teams share a factory by reviewing and version-controlling those artifacts; they do not depend on an implicit global default.

## Responsibilities and data flow

- **Rust library modules** (`rust/src/*.rs`) expose focused operations and types. [`rust/src/lib.rs`](../../rust/src/lib.rs) is the authoritative module export list; modules may run local tools, inspect or change repository state, or call providers. Public exports are not automatically agent-callable.
- **Operations and wrappers** provide narrow inputs and structured outcomes for supported work. Prefer them over an open-ended native command surface when they standardize the team's common path; use native tools as explicit fallbacks when an operation is absent.
- **Workflow graph contracts and runner** ([`rust/src/workflow.rs`](../../rust/src/workflow.rs)) validate and execute a graph supplied by the caller. The target project chooses operations, exact command choices, gates, and when the graph runs.
- **CLI** (`rust/src/main.rs`, [`rust/src/cli.rs`](../../rust/src/cli.rs)) installs project guidance and handles plugin lifecycle; it is separate from the npm plugin package contract and is not a factory runner.
- **Agent tools and MCP** ([`rust/src/agent_tools.rs`](../../rust/src/agent_tools.rs), [`rust/src/mcp_adapter.rs`](../../rust/src/mcp_adapter.rs)) cover selected contracts and host-wired adaptation. They are not a complete dispatcher, MCP server, or authorization service.
- **npm plugin bridge** ([`rust/src/plugins.rs`](../../rust/src/plugins.rs)) hosts the separate JavaScript API v2 contract through Node.js. It can distribute reusable plugin capabilities but is not the primary Metafac library API or a sandbox. See the [plugin API reference](../reference/plugin-api.md#rust-host-bridge).

## Failure and safety boundaries

A pipeline improves consistency; it does not provide authorization or isolation. Operations may require local executables, SDKs, credentials, network access, host callbacks, or provider configuration. Callers choose authorized operations, review destructive changes, and supply operator-controlled credentials. Hosts must authorize each effect independently and avoid exposing secrets through errors or retained output.

Workflow execution does not provide automatic resume, retry, or rollback. A caller-defined graph can repeat a mutation and does not make it idempotent. Applications composing mutations must define failure and recovery behavior, including uncertain external success and persistence failure. Tests should use injected runtimes and temporary repositories rather than live credentials or provider state.
