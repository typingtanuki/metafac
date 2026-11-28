---
name: metafac
description: Use Metafac as the meta-factory for building and using repository-specific AI-agent software factories.
---

# Metafac Rust utilities

Metafac is a meta-factory: use its Rust operations, workflow building blocks, and authoring rules to help an agent create a repository-specific software factory. The factory is a reviewed, version-controlled pipeline that gives agents and teammates one consistent contract.

Public modules are declared in `rust/src/lib.rs`; use canonical paths such as `metafac::system_resources` and `metafac::workflow`. A public Rust operation is not automatically an agent-callable tool: inspect the [capability index](../../../.metafac/metafac-docs/reference/capabilities.md) and [library API](../../../.metafac/metafac-docs/reference/library-api.md) for scope and boundaries.

Prefer a focused Metafac operation for recurring build, test, lint, and validation tasks when it constrains command selection and output better than an open-ended CLI. Keep the factory's command, arguments, configuration, limits, and gates explicit so an agent cannot silently vary the team's standard path. Use native tools when no suitable operation exists, and make that fallback visible.

The target repository owns its pipeline: keep its `WorkflowDefinition`, policy, and tests in version control. Metafac provides graph and operation building blocks, not a universal factory catalog. The host selects when to run the graph and remains responsible for authorization, credentials, dispatch, and recovery; `WorkflowEffect` metadata and persisted records do not authorize effects.

Use project-provided fixed wrappers for tests, builds, and linting when available. Otherwise use the documented Rust commands and report the fallback. Run `cargo test --locked --all-targets` and `cargo build --locked`; cross-platform behavior is verified by the Linux, Windows, and macOS CI matrix.

## Agent tools and plugins

`metafac::agent_tools` exposes selected tool contracts, not a complete Rust export registry or dispatcher. `metafac::mcp_adapter` adapts a host-selected subset; it does not provide MCP transport, dispatch policy, or authorization. Hosts must wire each operation, validate values, authorize every consequential call, and control sensitive error output.

The npm API v2 remains a separate JavaScript plugin boundary hosted through Node.js. It is not a Rust crate API or a sandbox. Use `metafac prime` to discover installed, trusted, API-compatible plugin entries; `metafac prime --json` emits machine-readable descriptors. Prime calls plugin `describe()` methods but never invokes an operation. Importing plugins executes JavaScript with the user's permissions.

Select a namespaced plugin entry from prime output and inspect its schemas, declared effects, credentials, and required tools. Descriptions are capability metadata, not authorization. Containers are defense in depth, not a security boundary; independently review and authorize images, commands, mounts, network access, resource limits, and forwarded credentials.

For secrets, use a host-owned provider that authorizes the exact operation and command. Never place secrets in arguments, workflow metadata, prompts, or retained output; redaction is not a security boundary.

Run `metafac init` inside a Git repository to create `.metafac/package.json`, install packaged docs and generic skills, and add managed agent guidance. It does not modify the root package manifest or create a workflow. Use `metafac install <canonical-package-name>`, `metafac list`, `metafac update --plugins`, and `metafac remove <canonical-package-name>` to manage npm plugins. Install and update require explicit user trust; `--trust` is only for authorized non-interactive use. Plugin state lives in `.metafac/plugins/`.
