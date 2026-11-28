---

id: "publish-plugins"
title: "Author and validate a Metafac plugin"
revision: 2
trailingNewlines: 1
description: "How-to for Author and validate a Metafac plugin; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Author and validate a Metafac plugin

A plugin is an npm package containing one or more independently callable Metafac steps or pure checks. The API and local package validator are described in the [Plugin API reference](../reference/plugin-api.md).

## Author

1. Use a canonical npm package name, for example `@acme/metafac-plugin-security`. Do not rely on short aliases.
2. Set `metafac.apiVersion: 2`, a package-relative `metafac.entrypoint`, and aggregate `effects`, `credentials`, and `requiredTools` in `package.json`. Add Zod v4 as a runtime dependency. The aggregate declarations must equal the union of exported entry descriptions.
3. Export a default `MetafacPlugin` object from that entrypoint. Keep entry IDs stable and local to the package; Metafac supplies the package namespace.
4. Put behavior in `run(input, context, runtime?)` or `evaluate(input, context)`. Declare Zod v4 `inputSchema` and `contextSchema` on each entry; TypeScript signatures should use `MetafacStep<typeof inputSchema, typeof contextSchema>` or `MetafacCheck<...>` so the argument types come from those schemas. Keep values serializable and workflow orchestration outside the operation.
5. Implement synchronous `describe()` on every entry. Include truthful purpose, result JSON Schema, effects, credential names, required tools, examples with input/context/result, and documentation links. Metafac generates input/context JSON Schema from the Zod schemas and includes their descriptions in prime context; add concise `.describe()` text to each schema and each field, especially explaining metadata requirements, formats, units, and accepted values. Do not read credentials, perform I/O, or mutate state in `describe()`.
6. Keep each operation directly callable from a test or CLI: accept explicit serializable input/context and return structured output without requiring workflow metadata, prompts, or ambient workflow state. Test the operation and descriptor directly. A human-facing CLI can be a thin boundary adapter that parses input/context and calls the same operation; optional workflow adapters should wrap it.
7. Keep released versions semver-compatible: patch releases fix bugs, minor releases add backward-compatible behavior, and breaking operation/schema/API changes require a major version. Declare runtime dependencies in `dependencies`; never put secret values in package metadata, descriptors, examples, or logs.
8. For a command-backed tool, choose the executable, arguments, configuration source, and failure semantics deliberately; constrain caller variability to the supported operation and keep agent-visible output concise. Include a focused agent skill and a usage guide, link the guide in `describe().docsUrl`, and instruct agents to use the tool instead of the corresponding native command when it covers the task.

## Validate locally

Build a package and validate its canonical identity, exact version, API declaration, entrypoint, exported operations, Zod input/context schemas, descriptions, and result JSON Schemas:

```ts
import { validatePluginPackage } from "metafac/plugins";

const result = await validatePluginPackage("./examples/plugins/text-tools");
console.log(result.name, result.version, result.plugin.entries.map((entry) => entry.id));
```

`validatePluginPackage` imports the local entrypoint, converts each entry's Zod input/context schemas to JSON Schema, and calls every `describe()` method. This is not a static scanner or sandbox; use it only on code you trust. Local paths are for development validation only and are never accepted by `metafac install`.

Before publication, inspect the package contents without running package scripts:

```sh
npm pack --dry-run --ignore-scripts
```


## Trust and publication

Metafac plugins are executable code, not declarative data. Loading a package and calling `describe()` runs its JavaScript with the current user's permissions. Metafac provides no sandbox. Review the package and its dependencies before trusting it; integrity and metadata do not prove safety. Current install/update commands disable npm lifecycle scripts, but imported plugin code and dependencies can still use filesystem, network, or environment access.

Use package SemVer for compatible changes to the plugin's behavior and contract; increment `metafac.apiVersion` only for incompatible host/plugin interface changes. See the [compatibility policy](../reference/plugin-api.md#compatibility-and-versioning) and [migration guide](migrate-to-plugins.md) before publishing.

## Rust host behavior

The Rust library host uses the same API v2 package contract, requires Node.js and the plugin's Zod dependency, and launches a fresh Node process for each describe, validation, or invocation call. Module-level state does not persist between calls. Its default process timeout is five minutes; a supplied runtime context receives a timeout-driven `AbortSignal`, but the host exposes no caller-driven cancellation. The bridge is not a sandbox. See the [Rust host bridge contract](../reference/plugin-api.md#rust-host-bridge) for schema limits and Windows npm discovery.
