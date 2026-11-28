---

id: "architecture"
title: "Architecture and design"
revision: 2
trailingNewlines: 1
description: "Explains Metafac's Rust library, CLI, caller-owned workflows, and npm plugin boundary."
quadrant: explanation
---

# Architecture and design

Metafac's primary product is a Rust library and CLI. The crate exposes focused repository, host, ecosystem, artifact, and workflow modules. Callers choose operations, supply runtime dependencies as required, and authorize consequential effects. Workflow graphs are caller-owned; Metafac does not select or execute a default workflow catalog.

## System context

```mermaid
flowchart LR
    Caller["Application or agent host"] -->|selects Rust crate operations| Metafac["Metafac Rust library"]
    CLI["metafac CLI"] --> Metafac
    Metafac -->|bounded commands and file operations| Repository["Target repository"]
    Metafac -->|host-authorized operations| Providers["Git / Beads / task trackers / other providers"]
    Caller -->|supplies graph and execution choice| Runner["Caller-owned workflow"]
    Runner -->|invokes selected operations| Metafac
    Metafac -->|Node bridge for npm API v2 only| Plugins["JavaScript plugins"]
```

## Responsibilities and data flow

- **Rust library modules** (`rust/src/*.rs`) expose focused operations and types. [`rust/src/lib.rs`](../../rust/src/lib.rs) is the authoritative module export list; modules may run local tools, inspect or change repository state, or call providers. Public exports are not automatically agent-callable.
- **CLI** (`rust/src/main.rs`, [`rust/src/cli.rs`](../../rust/src/cli.rs)) is the Rust executable interface. It is separate from the npm plugin package contract.
- **Workflow graph contracts and runner** ([`rust/src/workflow.rs`](../../rust/src/workflow.rs)) validate and execute a graph provided by the caller. Supporting modules provide previews, event projections, persistence, queueing, budgets, and durable work-item utilities; they do not register or choose a default application workflow.
- **Agent tools and MCP** ([`rust/src/agent_tools.rs`](../../rust/src/agent_tools.rs), [`rust/src/mcp_adapter.rs`](../../rust/src/mcp_adapter.rs)) cover selected contracts and host-wired adaptation. They are not a complete dispatcher, MCP server, or authorization service.
- **npm plugin bridge** ([`rust/src/plugins.rs`](../../rust/src/plugins.rs)) hosts the separate JavaScript API v2 contract through Node.js. It is not the primary Metafac library API and is not a sandbox. See the [plugin API reference](../reference/plugin-api.md#rust-host-bridge).

Callers decide whether a direct operation or caller-owned graph fits the task. Workflow context and persisted run data do not establish authorization or proof of external state. Some older guide text described TypeScript workflow adapters, but those package paths are not supported root APIs; where the Rust crate has an operation counterpart, callers compose it in their own `WorkflowAction` or `WorkflowCheck`.

## Failure and safety boundaries

Operations may require local executables, SDKs, credentials, network access, host callbacks, or provider configuration; requirements and side effects vary by module. Callers remain responsible for choosing authorized operations, reviewing destructive changes, and supplying operator-controlled credentials. Tool hosts must authorize each effect independently and avoid exposing secrets through errors or retained output.

Workflow execution does not provide automatic resume, retry, or rollback. A caller-defined bounded graph can repeat a mutation and does not make it idempotent. Applications composing mutations must define failure and recovery behavior, including uncertain external success and persistence failure. Tests and integrations should use injected runtimes and temporary repositories rather than live credentials or provider state.
