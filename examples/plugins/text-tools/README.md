# Metafac text-tools plugin example

This directory is a minimal, publishable npm plugin package. It provides one standalone step and one pure check. The operations do not import or depend on Metafac workflow context.

Use the public TypeScript declarations from `metafac/plugins` when authoring a TypeScript plugin. The JavaScript example keeps the runtime package dependency surface empty; `metafac` validates the exported default plugin object and the package manifest.

Validate this local package with `validatePluginPackage` before publishing. Validation imports the package entrypoint and calls each `describe()` method; only run it on code you trust. Local validation does not add this package as an install identity. `metafac install` accepts canonical npm package names, not local paths.
