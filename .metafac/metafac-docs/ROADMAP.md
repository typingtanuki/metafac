# Roadmap

This page records strategic direction only. Track actionable work, priorities, and blockers in Beads. No active proposals are listed here.

## Current boundaries

- The library and CLI are Rust; the separate JavaScript surface is the npm plugin API v2.
- Workflow composition and authorization remain caller-owned. Metafac does not provide a default workflow catalog or select a workflow to run.
- Plugin installation and execution follow the documented user-trust boundary. The plugin-system record describes implemented behavior, not pending work.

See [plugin system and trust boundary](explanations/plugin-system-roadmap.md), [architecture](explanations/architecture.md), and [release notes](RELEASE_NOTES.md).

## Historical task records

These records describe completed or superseded work; they are not current API contracts:

- [Organize workflow steps by lifecycle category](explanations/organize-workflow-steps.md).
- [Add static code analysis workflow steps and technology examples](explanations/add-static-code-analysis.md).
- [Configurable verification](explanations/configurable-verification.md).
- [Persist workflow execution history](explanations/persist-workflow-history.md).
- [Recover interrupted Beads workflows](explanations/recover-interrupted-beads.md).
