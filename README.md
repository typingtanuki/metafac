# Metafac

Metafac provides a TypeScript utility library for coding agents and a CLI for managing trusted project-local plugins. It includes reusable repository, Git, task-tracker, diagnostics, validation, security, workflow-composition, and plugin API utilities. See the [plugin-system roadmap](docs/PLUGIN_SYSTEM_ROADMAP.md) for generated agent context.

## Use the utilities

Install the package in the agent's project and import a focused integration:

```ts
import { runConfiguredLighthouse } from "metafac/integrations/lighthouse";

const repositoryPath = process.cwd();
const result = await runConfiguredLighthouse(repositoryPath);
```

Package subpaths are grouped under `metafac/integrations/*`, `metafac/workflow/*`, and `metafac/plugins`. Integrations perform bounded operations and return typed results. Workflow types, steps, actions, checks, and `runWorkflow` are available when a task needs an explicit sequence; there is no default workflow selector or catalog.

## Manage plugins

After `metafac init`, manage canonical npm plugin packages with the local CLI:

```sh
pnpm --dir .metafac exec metafac install @acme/metafac-plugin-example
pnpm --dir .metafac exec metafac list
pnpm --dir .metafac exec metafac update --plugins
pnpm --dir .metafac exec metafac remove @acme/metafac-plugin-example
```

`pnpm --dir .metafac exec metafac prime` reports currently installed, user-trusted plugin entries; an empty list does not mean built-in utilities are unavailable. To select built-in operations, read [`docs/reference/capabilities.md`](docs/reference/capabilities.md), [`docs/reference/library-api.md`](docs/reference/library-api.md), and the generated [`capability registry`](docs/reference/capability-registry.json). Those documents describe callable APIs and schemas, not host wiring or authorization.

Use `metafac --version` to identify the package version and CLI entrypoint SHA-256; use `metafac --help` to check supported commands. A linked checkout's CLI runs from `dist/`, so rebuild with `pnpm run build` after changing source before using it through `.metafac`.

## Initialize a repository

From inside a Git repository, run:

```sh
metafac init
```

This installs the current Metafac package as a local development dependency inside `.metafac/`, without changing the project's `package.json` or lockfile. It creates `.metafac/package.json` (no pipeline is generated), copies the `metafac` and `metafac-workflow-author` skills into `.agents/skills/` with documentation links routed through the installed package, and adds managed guidance to `AGENTS.md` while preserving other instructions. Use `metafac init --agent claude` to target `CLAUDE.md`, or `--agent cursor` to target `.cursor/rules/metafac.mdc`. Run `metafac init --agent <codex|claude|cursor> --check` to report missing or drifted managed instructions or skills without modifying files.

## Documentation

### Tutorials and how-to guides
- [Compose workflows from utilities](docs/how-to-guides/compose-workflows.md).
- [Add a workflow step](docs/how-to-guides/add-a-workflow-step.md).
- [Write a pure check](docs/how-to-guides/write-pure-checks.md).
- [Write a workflow action](docs/how-to-guides/write-workflow-actions.md).
- [Use task-tracker steps](docs/how-to-guides/use-task-tracker-steps.md).
- [Use pull-request steps](docs/how-to-guides/use-pull-request-steps.md).
- [Use Git workflow steps](docs/how-to-guides/use-git-workflow-steps.md).
- [Use linter steps](docs/how-to-guides/use-linter-steps.md).
- [Use static analysis](docs/how-to-guides/use-static-analysis.md).
- [Use unit-test steps](docs/how-to-guides/use-unit-test-steps.md).
- [Use the Gradle test step](docs/how-to-guides/use-gradle-test-step.md).
- [Run commands with retained output logs](docs/how-to-guides/run-logged-command.md).
- [Use compiler steps](docs/how-to-guides/use-compiler-steps.md).
- [Use security scanning](docs/how-to-guides/use-security-scan-steps.md).
- [Use container checks](docs/how-to-guides/use-container-checks.md).
- [Use Lighthouse audits](docs/how-to-guides/use-lighthouse.md).
- [Author and validate a plugin](docs/how-to-guides/publish-plugins.md).
- [Migrate reusable operations to plugins](docs/how-to-guides/migrate-to-plugins.md).

### Reference
- [Utility and workflow sample reference](docs/reference/index.md).
- [Agent capability index](docs/reference/capabilities.md).
- [Machine-readable tool contracts and library API](docs/reference/library-api.md).
- [GitHub issue, pull-request, review, and Actions context](docs/how-to-guides/use-github-context.md).
- [Mutation retry and recovery contracts](docs/reference/mutation-retries.md).
- [Platform support](docs/reference/platform-support.md).
- [Feature workflow sample](docs/reference/workflows/feature-workflows.md).
- [Closed-bead review sample](docs/reference/workflows/review-closed-bead.md).
- [Plugin API](docs/reference/plugin-api.md).

### Explanation
- [Architecture and design](docs/explanation/architecture.md).

## Development

pnpm is the supported package manager. The package exposes typed subpath exports and is currently private. `pnpm --dir .metafac exec metafac` runs the linked checkout's built CLI from `dist/`; rebuild after changing source, then inspect its identity:
`pnpm check:fast` runs tests, lint, and offline agent fixture/grader checks without model requests. `pnpm check:ci` adds typecheck, build, package/API/CLI, and documentation gates; cross-platform CI uses this same pipeline.

```sh
pnpm install
pnpm check:fast
pnpm check:ci
pnpm --dir .metafac exec metafac --version
pnpm eval:agent -- --smoke
```

See [agent evaluation guidance](eval/README.md) to run the model-backed behavior cases.
