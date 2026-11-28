# Roadmap

Metafac's strategic aim is to help AI agents construct repository-specific software factories: version-controlled pipelines that constrain recurring tools, output, and gates so agents and teammates follow the same process. Track actionable work, priorities, and blockers in Beads; this page is not a task backlog.

## Current boundaries

- The library and CLI are Rust; the separate JavaScript surface is the npm plugin API v2.
- Metafac supplies operations, workflow building blocks, and authoring guidance; each target repository owns and versions its factory pipeline. The current CLI does not generate or run a default project factory.
- Plugin installation and execution follow the documented user-trust boundary. The plugin-system record describes implemented behavior, not pending work.

See [plugin system and trust boundary](explanations/plugin-system-roadmap.md), [architecture](explanations/architecture.md), and [release notes](RELEASE_NOTES.md).

## Historical task records

These records describe completed or superseded work; they are not current API contracts:

- [Organize workflow steps by lifecycle category](explanations/organize-workflow-steps.md).
- [Add static code analysis workflow steps and technology examples](explanations/add-static-code-analysis.md).
- [Configurable verification](explanations/configurable-verification.md).
- [Persist workflow execution history](explanations/persist-workflow-history.md).
- [Recover interrupted Beads workflows](explanations/recover-interrupted-beads.md).
