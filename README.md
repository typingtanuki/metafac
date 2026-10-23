# Software Factory

A TypeScript command-line tool that runs a feature request through a repository workflow: inspect Beads support, verify a clean Git tree, create a Beads issue when available, implement and review the change with the pi SDK, commit it, and close the issue.

## Quick start

```sh
pnpm install
pnpm start
```

The CLI interactively asks for a feature request, the repository path, and a pi model. See the [first-feature tutorial](docs/tutorials/first-feature.md).

## Documentation

### Tutorials
- [Build your first feature](docs/tutorials/first-feature.md)

### How-to guides
- [Run a feature workflow](docs/how-to-guides/run-a-feature-workflow.md) — written for both people and coding agents; the agent skill is at [`.agents/skills/software-factory/SKILL.md`](.agents/skills/software-factory/SKILL.md).

### Reference
- [CLI and workflow reference](docs/reference/cli-and-workflow.md)

### Explanation
- [Architecture and design](docs/explanation/architecture.md)

### Project planning and history
- [Roadmap](docs/ROADMAP.md)
- [Release notes](docs/RELEASE_NOTES.md)

## Development

```sh
pnpm install
pnpm typecheck
pnpm test
```
