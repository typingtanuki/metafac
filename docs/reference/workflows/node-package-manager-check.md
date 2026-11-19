# Node package manager validation workflow sample

This caller-owned graph runs the selected package manager's `test`, `build`, and `lint` scripts in order. The packaged [source example](../../../examples/workflows/node-package-manager-check.ts) exports `createNodePackageManagerWorkflow("pnpm")`; constructing it runs no command.

The example uses the public `metafac` subpath imports and is compiled by `pnpm typecheck`. The [usage guide](../../how-to-guides/use-node-package-manager-steps.md) shows how to compose the steps directly. Project scripts are executable code; the caller selects the repository, execution time, and authorization policy.
