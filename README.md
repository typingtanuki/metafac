# Software Factory

A TypeScript command-line tool with interactive repository workflows: implement a feature from a request, or review a closed Beads issue against the current implementation and open follow-up beads for gaps.

## Quick start

```sh
pnpm install
pnpm start
```

The CLI first lets you choose an explicit technology workflow and review its step graph, then collects its inputs and offers model selection for the workflow's LLM roles. Feature workflows are available for Java/Gradle, Kotlin/Gradle, Kotlin Multiplatform/Gradle, pnpm, npm, and Jest; each runs only its declared build and test commands, without detecting tooling. For a mixed-stack repository, run each technology workflow separately. Inspect runs with `pnpm start -- history`, view one with `pnpm start -- show <run-id>`, or report outcomes and retry/duration metrics with `pnpm start -- metrics`. See the [first-feature tutorial](docs/tutorials/first-feature.md).

## Documentation

### Tutorials
- [Build your first feature](docs/tutorials/first-feature.md)

### How-to guides
- [Initialize a repository](docs/how-to-guides/initialize-metafac-repository.md).
- [Run a configured metafac workflow](docs/how-to-guides/run-metafac-workflow.md).
- [Run a feature workflow](docs/how-to-guides/run-a-feature-workflow.md) — written for both people and coding agents; the agent skill is at [`.agents/skills/software-factory/SKILL.md`](.agents/skills/software-factory/SKILL.md).
- [Review implementation against a closed bead](docs/how-to-guides/review-closed-bead.md).
- [Add a workflow step](docs/how-to-guides/add-a-workflow-step.md).
- [Compose repository-specific and built-in workflows](docs/how-to-guides/compose-workflows.md).
- [Write a pure check](docs/how-to-guides/write-pure-checks.md).
- [Write a workflow action](docs/how-to-guides/write-workflow-actions.md).
- [Use provider-neutral task-tracker steps](docs/how-to-guides/use-task-tracker-steps.md).
- [Use provider-neutral pull-request steps](docs/how-to-guides/use-pull-request-steps.md).
- [Use safe Git workflow steps](docs/how-to-guides/use-git-workflow-steps.md).
- [Use project-aware linter steps](docs/how-to-guides/use-linter-steps.md).
- [Add static-analysis workflow steps](docs/how-to-guides/use-static-analysis.md).
- [Use project-aware unit-test steps](docs/how-to-guides/use-unit-test-steps.md).
- [Use project-aware compiler steps](docs/how-to-guides/use-compiler-steps.md).
- [Use dependency security scanning](docs/how-to-guides/use-security-scan-steps.md).
- [Use container build and test checks](docs/how-to-guides/use-container-checks.md).
- [Use Lighthouse web quality audits](docs/how-to-guides/use-lighthouse.md).

### Reference
- [Repository configuration](docs/reference/metafac-config.md).
- [CLI and workflow reference](docs/reference/cli-and-workflow.md)
- [Workflow and step catalog](docs/reference/index.md) — registered workflows, step summaries, and detailed references.
- [Supported platforms and integration behavior](docs/reference/platform-support.md)

### Explanation
- [Architecture and design](docs/explanation/architecture.md)

### Project planning and history
- [Roadmap](docs/ROADMAP.md)
- [Release notes](docs/RELEASE_NOTES.md)

## Development

Software Factory is currently run from a local source checkout; it is not published to a package registry. pnpm is the supported package manager; `pnpm-lock.yaml` is the canonical dependency lockfile. After `pnpm setup` has added pnpm's global bin directory to `PATH`, run `pnpm run deploy:local` to rebuild `dist/` and install this checkout into global scope as `metafac`. If you linked an older checkout under the package name `software-factory`, remove that old link once with `pnpm remove --global software-factory`; remove the current global installation with `pnpm remove --global metafac` when finished.

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm run build
```
