---

id: "plugin-api"
title: "Plugin API"
revision: 3
trailingNewlines: 0
description: "Reference for Plugin API and its current contract, requirements, and limits."
quadrant: reference
---

# Plugin API

Metafac plugins publish reusable steps and checks as npm packages. A plugin operation is independently callable; it does not require `WorkflowContext`. Workflow adapters remain optional and belong around the same operation.

## Package contract

Declare the package identity and API entry point in `package.json`:

```json
{
  "name": "@acme/metafac-plugin-example",
  "version": "1.0.0",
  "type": "module",
  "dependencies": { "zod": "^4.0.0" },
  "metafac": {
    "apiVersion": 2,
    "entrypoint": "./dist/index.js",
    "effects": ["read-only"],
    "credentials": [],
    "requiredTools": []
  }
}
```

The package's default entrypoint export is a `MetafacPlugin` from `metafac/plugins`. Entry IDs are lowercase local identifiers; Metafac namespaces them using the canonical package name as `<package-name>#<entry-id>`.

```ts
import { z } from "zod";
import type { MetafacCheck, MetafacPlugin, MetafacStep } from "metafac/plugins";

const textInput = z.strictObject({
  text: z.string().describe("Text to count or search."),
}).describe("Input for the text operation.");
const emptyContext = z.strictObject({}).describe("No additional runtime context is required.");

const wordCount: MetafacStep<typeof textInput, typeof emptyContext> = {
  id: "word-count",
  inputSchema: textInput,
  contextSchema: emptyContext,
  describe: () => ({
    title: "Count words",
    summary: "Count non-empty words in text.",
    description: "Counts whitespace-separated words without external I/O.",
    resultSchema: { type: "object", properties: { wordCount: { type: "integer", minimum: 0 } }, required: ["wordCount"], additionalProperties: false },
    effects: ["read-only"],
    credentials: [],
    requiredTools: [],
    examples: [{ input: { text: "one two" }, context: {}, result: { wordCount: 2 } }],
  }),
  run: ({ text }) => ({ wordCount: text.trim() ? text.trim().split(/\s+/u).length : 0 }),
};

const hasWords: MetafacCheck<typeof textInput, typeof emptyContext> = {
  id: "has-words",
  inputSchema: textInput,
  contextSchema: emptyContext,
  describe: () => ({
    title: "Check for words",
    summary: "Check whether text contains at least one word.",
    description: "A pure text check.",
    resultSchema: { type: "boolean" },
    effects: ["read-only"],
    credentials: [],
    requiredTools: [],
  }),
  evaluate: ({ text }) => text.trim().length > 0,
};

const plugin: MetafacPlugin = {
  apiVersion: 2,
  steps: [wordCount],
  checks: [hasWords],
};

export default plugin;
```

This self-contained example shows the JavaScript API v2 contract; explanatory snippets elsewhere are descriptive, not executable documentation gates.

`MetafacStep<InputSchema, ContextSchema>` types `run(input, context, runtime?)` from `z.input<InputSchema>` and `z.input<ContextSchema>`. `MetafacCheck` applies the same schema-derived types to `evaluate(input, context)`. A model-bound step can declare, for example, `z.strictObject({ model: z.string().min(1).describe("Model ID selected by the caller") })` as its `contextSchema`; the selected model value is passed as the second argument. The optional `PluginRuntimeContext` remains a separate third argument for signal and working-directory details. Use Zod v4 schemas with JSON-Schema-representable input and context contracts.

Entry `inputSchema` and `contextSchema` are Zod v4 schemas on the step/check. `describe()` returns descriptive metadata and a JSON Schema `resultSchema`; Metafac converts the Zod schemas to JSON Schema for generated context. Effect metadata communicates risk but does not grant permission. The host must validate input, context, and output and authorize effects independently.

`validatePluginDefinition(packageName, plugin)` validates API version, Zod input/context schemas, entry IDs, operations, descriptions, and result schemas, returning namespaced entries with input/context/result validators. `validatePluginPackage(path)` additionally validates package identity, version, `metafac` metadata, and entrypoint containment, then imports the entrypoint and validates the default export. Package validation executes that package's code and `describe()` methods with the current user's permissions; only validate code you trust. Local package validation is a development workflow, not an install identity: `metafac install` accepts canonical npm package names only.

The [example package](../../examples/plugins/text-tools/) has a publishable `package.json` and exercises both a step and a check. Use `npm pack --dry-run --ignore-scripts` to inspect the artifact before publishing. For dependency, semver, credential, and publication guidance, see [Plugin package validation and publishing](../how-tos/publish-plugins.md).

## Compatibility and versioning

Plugin package SemVer and the integer `metafac.apiVersion` are independent. Package SemVer versions the plugin's public behavior and input/result contract. `metafac.apiVersion` identifies the host/plugin interface. This host supports API version `2`; the supported-version list is immutable at runtime, and the manifest's `metafac.apiVersion` must match the plugin's default export `apiVersion`.

An incompatible host/plugin interface requires a new integer API version. Additive changes may remain within an existing API version only when old plugins and hosts remain compatible; do not add required fields or change existing semantics without a new API version. Hosts may support multiple versions explicitly, but Metafac provides no automatic adapter. `metafac install` rejects unsupported API versions before prompting or writing project state; `metafac list` marks already-installed incompatible packages, and `metafac prime` omits them without importing their code.

API version 2 is the first supported contract; API v1 was a private pre-release contract and is not supported. No released API version is deprecated. Before removing a future supported version, Metafac will publish a deprecation notice and migration guide in a prior major release, then remove support only in a later major release. Plugin package major releases remain governed by SemVer and require renewed trust when installed at a different version.

## Rust host bridge

The Rust crate hosts the same npm API v2 packages through `plugins::PluginManager` and `NodeEsmRuntime`. It requires Node.js and each plugin's installed Zod v4 dependency. `SystemNpmRunner` disables npm lifecycle scripts, invokes commands without a shell, and on Windows runs npm's JavaScript CLI through Node; set `NPM_CLI_JS` if automatic CLI discovery fails. This is a library host, not an MCP server or sandbox.

Each describe, input/context validation, and invocation starts a fresh Node process. Module-level state is not shared between calls. The Rust authorized-call helper uses Zod `safeParse()` to validate input and context, then passes the original JSON values to the operation, matching the TypeScript `z.input` contract; Zod transformations/defaults are not applied. Raw `PluginRuntime::invoke` is lower-level and does not validate inputs/results, verify trust, or authorize. Result values use Rust Draft 2020-12 validation; external schema references are rejected, `format` assertions are disabled, and schema/output sizes are bounded. Plugin stdout is separate from the result channel.

`NodeEsmRuntime` defaults to a five-minute process timeout; callers can set a positive timeout with `with_timeout_ms`. When a caller supplies a runtime-context object, the bridge preserves its `workingDirectory` and provides an `AbortSignal` that fires up to one second before the process timeout. The Rust host does not expose caller-driven cancellation; the process timeout is the hard stop. Plugin code still runs with host permissions.

## Generated capability context

`metafac prime` imports each installed, user-trusted, API-compatible package and calls each entry's `describe()` method. It converts each step/check's Zod input and context schemas to JSON Schema. Both Markdown and JSON output include fixed tool philosophy: prefer supported wrappers over ad hoc native commands, minimize output and inspect retained logs only as needed, and provide skills and usage guides that replace native alternatives. Markdown summarizes purpose, input/context/result schemas with their Zod descriptions, effects, credential/tool requirements, invocation guidance, and documentation links; `--json` emits the complete generated schemas and examples. The prime context format is version 2. Markdown is limited to 128 KiB and JSON to 1 MiB; output over either limit fails rather than silently truncating descriptors.

Priming never calls a step's `run()` or a check's `evaluate()`. Importing a trusted package and calling `describe()` still execute arbitrary JavaScript with the user's permissions; there is no sandbox. Generated descriptions are metadata, not authorization. A host must validate inputs and context and authorize effects independently.
