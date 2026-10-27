# Author and validate a Metafac plugin

A plugin is an npm package containing one or more independently callable Metafac steps or pure checks. The API and local package validator are described in the [Plugin API reference](../reference/plugin-api.md).

## Author

1. Use a canonical npm package name, for example `@acme/metafac-plugin-security`. Do not rely on short aliases.
2. Add `metafac.apiVersion: 1`, a package-relative `metafac.entrypoint`, and aggregate `effects`, `credentials`, and `requiredTools` to `package.json`. The aggregate declarations must equal the union of exported entry descriptions; they let users review package risk before installing without duplicating the full entry catalog.
3. Export a default `MetafacPlugin` object from that entrypoint. Keep entry IDs stable and local to the package; Metafac supplies the package namespace.
4. Put behavior in `run(input, runtime?)` or `evaluate(input)`. Keep inputs/results serializable, publish Draft 2020-12 schemas, and keep workflow context out of the operation.
5. Implement synchronous `describe()` on every entry. Include truthful effects, credential names, required tools, input/result schemas, examples, and documentation links. Do not read credentials, perform I/O, or mutate state in `describe()`.
6. Keep each operation directly callable from a test or CLI: accept explicit serializable input and return structured output without requiring workflow metadata, prompts, or ambient workflow state. Test the operation and descriptor directly. A human-facing CLI can be a thin boundary adapter that parses input and calls the same operation; optional workflow adapters should wrap that operation.
7. Keep released versions semver-compatible: patch releases fix bugs, minor releases add backward-compatible behavior, and breaking operation/schema/API changes require a major version. Declare runtime dependencies in `dependencies`; never put secret values in package metadata, descriptors, examples, or logs.

## Validate locally

Build a package and validate its canonical identity, exact version, API declaration, entrypoint, exported operations, descriptions, and JSON Schemas:

```ts
import { validatePluginPackage } from "metafac/plugins";

const result = await validatePluginPackage("./examples/plugins/text-tools");
console.log(result.name, result.version, result.plugin.entries.map((entry) => entry.id));
```

`validatePluginPackage` imports the local entrypoint and calls every `describe()` method. This is not a static scanner or sandbox; use it only on code you trust. Local paths are for development validation only and are never accepted by `metafac install`.

Before publication, inspect the package contents without running package scripts:

```sh
npm pack --dry-run --ignore-scripts
```


## Trust and publication

Metafac plugins are executable code, not declarative data. Loading a package and calling `describe()` runs its JavaScript with the current user's permissions. Metafac provides no sandbox. Review the package and its dependencies before trusting it; integrity and metadata do not prove safety. Current install/update commands disable npm lifecycle scripts, but imported plugin code and dependencies can still use filesystem, network, or environment access.

Use package SemVer for compatible changes to the plugin's behavior and contract; increment `metafac.apiVersion` only for incompatible host/plugin interface changes. See the [compatibility policy](../reference/plugin-api.md#compatibility-and-versioning) and [migration guide](migrate-to-plugins.md) before publishing.
