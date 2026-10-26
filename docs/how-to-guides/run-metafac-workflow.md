# Run a configured metafac workflow

**Use this guide when:** validating or running a repository-local custom TypeScript workflow, or running an existing registered workflow from `.metafac.json`.

## Custom TypeScript workflow

After `metafac init` has installed metafac as a local development dependency, validate and execute an exported workflow from the repository root (or any subdirectory):

```sh
metafac check workflows/my-workflow.ts
metafac run workflows/my-workflow.ts
```

The module must export a named `workflow` object. `check` loads the module and validates graph structure without running its steps; loading still evaluates the module, so only check trusted code. `run <file>` executes it and passes the repository root as `repositoryPath`. Node/TypeScript module imports are resolved normally from the workflow file, including `metafac/workflow/...` and `metafac/integrations/...` exports.

`metafac init` links the currently installed metafac checkout into the repository's `devDependencies` using a local path. This is intentionally machine-local for now: other developers should run `metafac init` in their checkout to refresh the link. The package remains private and is not published to a registry.

## Legacy registered workflow

For repositories that already have a supported `.metafac.json`, run `metafac run` with no file argument. It loads the registered workflow and runs it with the Git root. Feature workflows still prompt for the feature request and model selections. `metafac init` no longer creates or replaces this configuration; the legacy format is documented in the [reference](../reference/metafac-config.md).

Run history remains available through `metafac history`, `metafac show <run-id>`, and `metafac metrics [limit | run-id]` from any directory.
