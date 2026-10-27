# Plugin API

Metafac plugins publish reusable steps and checks as npm packages. A plugin operation is independently callable; it does not require `WorkflowContext`. Workflow adapters remain optional and belong around the same operation.

## Package contract

Declare the package identity and API entry point in `package.json`:

```json
{
  "name": "@acme/metafac-plugin-example",
  "version": "1.0.0",
  "type": "module",
  "metafac": {
    "apiVersion": 1,
    "entrypoint": "./dist/index.js",
    "effects": ["read-only"],
    "credentials": [],
    "requiredTools": []
  }
}
```

The package's default entrypoint export is a `MetafacPlugin` from `metafac/plugins`. Entry IDs are lowercase local identifiers; Metafac namespaces them using the canonical package name as `<package-name>#<entry-id>`.

```ts
import type { MetafacPlugin } from "metafac/plugins";

const plugin = {
  apiVersion: 1,
  steps: [{
    id: "word-count",
    describe: () => ({
      title: "Count words",
      summary: "Count non-empty words in text.",
      description: "Counts whitespace-separated words without external I/O.",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
      resultSchema: { type: "object", properties: { wordCount: { type: "integer", minimum: 0 } }, required: ["wordCount"], additionalProperties: false },
      effects: ["read-only"],
      credentials: [],
      requiredTools: []
    }),
    run: ({ text }: { text: string }) => ({ wordCount: text.trim() ? text.trim().split(/\\s+/u).length : 0 })
  }],
  checks: [{
    id: "has-words",
    describe: () => ({
      title: "Check for words",
      summary: "Check whether text contains at least one word.",
      description: "A pure text check.",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
      resultSchema: { type: "boolean" },
      effects: ["read-only"],
      credentials: [],
      requiredTools: []
    }),
    evaluate: ({ text }: { text: string }) => text.trim().length > 0
  }]
} satisfies MetafacPlugin;

export default plugin;
```

A step's `run(input, runtime?)` receives serializable input and an optional `AbortSignal`/working directory. A check's `evaluate(input)` is a pure evaluator and receives no workflow context or runtime. Both return a value matching `resultSchema`; input and result schemas use JSON Schema Draft 2020-12. `describe()` is synchronous, deterministic, bounded, credential-free, and side-effect-free by contract. Calling it still executes trusted JavaScript in-process; Metafac does not sandbox plugins.

Descriptions are the source of context metadata. They include a title, summary, detailed description, input/result schemas, declared effects, credential names, required tools, optional examples, and an optional HTTPS documentation URL. Effect metadata communicates risk but does not grant permission. The host must validate input and output and authorize effects independently.

`validatePluginDefinition(packageName, plugin)` validates API version, entry IDs, operations, descriptions, and schemas, returning namespaced entries with input/result validators. `validatePluginPackage(path)` additionally validates package identity, version, `metafac` metadata, and entrypoint containment, then imports the entrypoint and validates the default export. Package validation executes that package's code and `describe()` methods with the current user's permissions; only validate code you trust. Local package validation is a development workflow, not an install identity: `metafac install` accepts canonical npm package names only.

The [example package](../../examples/plugins/text-tools/) has a publishable `package.json` and exercises both a step and a check. Use `npm pack --dry-run --ignore-scripts` to inspect the artifact before publishing. For dependency, semver, credential, and publication guidance, see [Plugin package validation and publishing](../how-to-guides/publish-plugins.md).

## Compatibility and versioning

Plugin package SemVer and the integer `metafac.apiVersion` are independent. Package SemVer versions the plugin's public behavior and input/result contract. `metafac.apiVersion` identifies the host/plugin interface. This host currently supports API version `1`; the supported-version list is immutable at runtime, and the manifest's `metafac.apiVersion` must match the plugin's default export `apiVersion`.

An incompatible host/plugin interface requires a new integer API version. Additive changes may remain within an existing API version only when old plugins and hosts remain compatible; do not add required fields or change existing semantics without a new API version. Hosts may support multiple versions explicitly, but Metafac provides no automatic adapter. `metafac install` rejects unsupported API versions before prompting or writing project state; `metafac list` marks already-installed incompatible packages, and `metafac prime` omits them without importing their code.

API version 1 is currently supported; no API version is deprecated. Before removing a supported version, Metafac will publish a deprecation notice and migration guide in a prior major release, then remove support only in a later major release. Plugin package major releases remain governed by SemVer and require renewed trust when installed at a different version.

## Generated capability context

`metafac prime` imports each installed, user-trusted, API-compatible package and calls each entry's `describe()` method. The default Markdown output summarizes purpose, schemas, effects, credential/tool requirements, invocation guidance, and documentation links; `metafac prime --json` emits complete validated schemas and examples. Markdown is limited to 128 KiB and JSON to 1 MiB; output over either limit fails rather than silently truncating descriptors.

Priming never calls a step's `run()` or a check's `evaluate()`. Importing a trusted package and calling `describe()` still execute arbitrary JavaScript with the user's permissions; there is no sandbox. Generated descriptions are metadata, not authorization. A host must validate inputs/results and authorize effects independently.
