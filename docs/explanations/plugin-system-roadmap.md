---

id: "plugin-system-roadmap"
title: "Plugin system and trust boundary"
revision: 4
trailingNewlines: 0
description: "Explains the current npm plugin lifecycle, Rust host, trust boundary, and distinction between plugin packages and binary releases."
quadrant: explanation
---

# Plugin system and trust boundary

**Status:** The supported plugin contract is API v2. This page describes current behavior and boundaries; it is not a delivery roadmap.

## Purpose and observable behavior

Metafac's library and CLI are Rust. The separate npm plugin API lets a plugin author distribute reusable JavaScript steps and checks. Each package has a canonical npm identity, a `metafac.apiVersion` declaration, and a default `MetafacPlugin` export. Entry IDs are namespaced by package identity. The [plugin API reference](../reference/plugin-api.md) defines the package, schema, compatibility, and host contracts.

The native CLI manages project-local plugins with `discover`, `install`, `list`, `update --plugins`, `remove`, and `prime`. `metafac prime` imports installed, user-trusted, API-compatible plugins and calls each entry's `describe()` method to produce Markdown or JSON capability context. It does not run steps or evaluate checks. See the [CLI reference](../reference/cli.md).

## State and lifecycle

`metafac init` creates project-local state under `.metafac/`. Installed plugin packages and their lock state are managed under `.metafac/plugins/`; the project declaration is not a trust grant. User trust is stored outside the repository in `~/.config/metafac/trust.json`, or under an absolute `$XDG_CONFIG_HOME/metafac/trust.json`.

Install accepts canonical npm package names, optionally pinned to an exact version. The CLI displays package identity and integrity and requires explicit trust before installation; `--trust` is for a caller that has already authorized the exact operation. Updates show proposed changes and require renewed trust for changed versions. Install and update disable npm lifecycle scripts. `remove` deletes only the selected Metafac-managed plugin state.

## Execution and trust boundary

The Rust host uses Node.js to load and invoke JavaScript plugins; plugins require their Zod v4 runtime dependency. Each describe, validation, or invocation call runs in a fresh Node process, so module state is not shared between calls. The default process timeout is five minutes. Imported plugin code and dependencies still run with the host user's permissions; Metafac provides no sandbox.

Trust and package integrity do not establish publisher identity or safety. Importing a trusted module and calling `describe()` executes code. Effect, credential, and tool metadata describe risk but grant no permission. A host must validate inputs and results and independently authorize effects. Raw plugin runtime calls are lower-level than the authorized helper and do not establish trust or authorization. See the [Rust host bridge contract](../reference/plugin-api.md#rust-host-bridge).

## Boundaries and distribution

Workflow composition, execution policy, and authorization remain caller-owned. The library exposes reusable operations and graph primitives, but the CLI does not select a workflow or provide a default workflow catalog. The npm plugin API is not a root TypeScript workflow adapter.

Plugin authors publish their own packages; this project provides no plugin publication pipeline or curated package catalog. The separate Rust CLI release workflow publishes tagged native archives for Linux, Windows, and macOS. That binary release process does not publish plugin packages.

## Further reading

- [Author and validate a plugin](../how-tos/publish-plugins.md)
- [Migrate reusable operations to plugins](../how-tos/migrate-to-plugins.md)
- [Rust plugin host](../../rust/src/plugins.rs) and [CLI dispatch](../../rust/src/cli.rs)
- [Native release workflow](../../.github/workflows/release-rust.yml)
