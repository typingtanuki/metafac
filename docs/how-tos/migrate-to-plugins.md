---

id: "migrate-to-plugins"
title: "Migrate reusable operations to plugins"
revision: 2
trailingNewlines: 1
description: "How-to for Migrate reusable operations to plugins; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Migrate reusable operations to plugins

Metafac's direct utilities and caller-owned workflow examples remain supported. Plugin packaging is an optional way to publish discoverable, standalone capabilities; it does not replace the library or turn workflow samples into defaults. Do not wrap every existing utility as a plugin.

## Decide what should become a plugin

Keep an operation as a direct library import when consumers already know which operation they need. Package it as a plugin when independent projects need to discover and reuse the capability through `metafac prime`, or when it has an independently versioned contract. Keep repository-specific policy, sequencing, and task graphs in the caller's project.

## Extract a standalone contract

1. Move the behavior behind an exported operation with serializable inputs and a stable structured result. Remove required `WorkflowContext`, workflow metadata, and prompts from the operation boundary. Make external dependencies and side effects explicit and document them; keep user interaction in the host or CLI adapter.
2. Implement a `MetafacStep` with `run(input, context, runtime?)` for an operation, or a pure `MetafacCheck` with `evaluate(input, context)`. Keep both directly callable without workflow orchestration or prompts. A human-facing CLI can parse explicit input/context and call the same operation through a thin adapter.
3. Declare Zod v4 `inputSchema` and `contextSchema` on each entry. Use `MetafacStep<typeof inputSchema, typeof contextSchema>` or `MetafacCheck<...>` so TypeScript derives the operation arguments from the schemas. Put purpose, result JSON Schema, effects, credential names, required tools, examples, and documentation links in synchronous `describe()` metadata. The generated context includes JSON Schema converted from the Zod input/context schemas.
4. Export a `MetafacPlugin` as the package's default export. Give each entry a stable lowercase ID; Metafac namespaces it as `<canonical-package-name>#<entry-id>`.
5. Declare matching aggregate effects, credentials, and tool requirements in `package.json` under `metafac`; package validation rejects a mismatch between those declarations and the entries' descriptions.

See the [plugin API](../reference/plugin-api.md) and [authoring guide](publish-plugins.md) for the exact TypeScript and manifest contracts.

## Version and publish safely

Plugin package SemVer and `metafac.apiVersion` are separate. Use SemVer for the plugin's agent-facing input/result contract and behavior; increment the integer API version only when the host/plugin interface itself changes incompatibly. This host supports API version 2; API v1 was a private pre-release contract and is not supported. Do not assume an API compatibility shim. Validate the package, test direct step/check invocation and schema boundaries, inspect the artifact with `npm pack --dry-run --ignore-scripts`, and document credentials and effects before publishing.

Use a canonical npm package name. Users install an exact version and explicitly trust its version and registry integrity. Install/update disable npm lifecycle scripts, but importing a trusted package to call `describe()` executes JavaScript with the user's permissions; plugins and their dependencies are not sandboxed.

## Keep the host and agent boundary explicit

`metafac prime` supplies descriptions for installed, trusted, API-compatible entries. It does not run operations. A host that invokes an entry must validate input and result and independently authorize declared effects. Effect and credential metadata are descriptions, not grants.

Skills should explain capability selection, inspection, trust, and invocation boundaries generically. Do not copy one plugin's names, schemas, or behavior into a shared skill; `prime` is the runtime inventory. Keep caller-owned workflows under `.metafac/` in the calling repository; `metafac init` does not generate a workflow.
