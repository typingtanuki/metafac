# Explanations

Context on Metafac's architecture, design boundaries, and historical decisions. Historical records are labeled as such and do not define current API behavior. This index covers the current pages under [explanations](explanations/); keep it in sync when that collection changes.

- [Add static code analysis workflow steps and technology examples](explanations/add-static-code-analysis.md) — Historical implementation record; current Rust static analysis is a direct operation, not a workflow-step adapter.
- [Metafac: a meta-factory for agent software factories](explanations/architecture.md) — Explains how Metafac's Rust building blocks and agent guidance help teams create repository-specific, low-noise software-factory pipelines, and distinguishes that goal from the current implementation.
- [Configurable verification before commit](explanations/configurable-verification.md) — Historical record of the superseded configurable verification workflow and its library-first replacement.
- [Organize workflow steps by lifecycle category](explanations/organize-workflow-steps.md) — Historical record of step-catalog organization; the current Rust library exposes operations and caller-owned graphs.
- [Persist workflow execution history](explanations/persist-workflow-history.md) — Historical record of the earlier run-history prototype; consult current Rust references for supported persistence behavior.
- [Plugin system and trust boundary](explanations/plugin-system-roadmap.md) — Explains the current npm plugin lifecycle, Rust host, trust boundary, and distinction between plugin packages and binary releases.
- [Recover interrupted Beads workflows](explanations/recover-interrupted-beads.md) — Historical record of interrupted-workflow recovery behavior; not a current retry or authorization policy.
