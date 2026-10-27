# Author and validate a Metafac plugin

A plugin is an npm package containing one or more independently callable Metafac steps or pure checks. The plugin API and package validator are described in the [Plugin API reference](../reference/plugin-api.md).

## Author

1. Use a canonical npm package name, for example `@acme/metafac-plugin-security`. Do not rely on short aliases.
2. Add `metafac.apiVersion: 1` and a package-relative `metafac.entrypoint` to `package.json`.
3. Export a default `MetafacPlugin` object from that entrypoint. Keep entry IDs stable and local to the package; Metafac supplies the package namespace.
4. Put behavior in `run(input, runtime?)` or `evaluate(input)`. Keep inputs/results serializable, publish Draft 2020-12 schemas, and keep workflow context out of the operation.
5. Implement synchronous `describe()` on every entry. Include truthful effects, credential names, required tools, input/result schemas, examples, and documentation links. Do not read credentials, perform I/O, or mutate state in `describe()`.
6. Test the operation directly and test the descriptor against `validatePluginDefinition`. If a workflow adapter is useful, add it as a thin optional wrapper around the same operation.

## Trust and publication

Metafac plugins are executable code, not declarative data. Loading a package and calling `describe()` runs its JavaScript with the current user's permissions. Metafac provides no sandbox. Review the package and its dependencies before trusting it; integrity and metadata do not prove safety. Metafac disables npm lifecycle scripts for plugin install/update, but does not prevent imported plugin code from using filesystem, network, or environment access.

Publish a versioned npm package and retain stable API compatibility. Metafac's package validator, install commands, and package/lock checks are described in the [plugin-system roadmap](../PLUGIN_SYSTEM_ROADMAP.md); use only the commands supported by the installed Metafac release.
