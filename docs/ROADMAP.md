# Roadmap

Proposed work, in alphabetical order:
- [Metafac plugin system](PLUGIN_SYSTEM_ROADMAP.md) — third-party steps/checks, package installation, trust, and generated agent context.

These are proposals, not release commitments. Completed or superseded work should be removed from this list and recorded in `docs/RELEASE_NOTES.md` when appropriate.

## Completed and superseded task records

These detailed task documents are retained for historical context; they are not active roadmap items:

- [Organize workflow steps by lifecycle category](tasks/organize-workflow-steps.md) (complete).
- [Add static code analysis workflow steps and technology examples](tasks/add-static-code-analysis.md) (complete).
- [Configurable verification](tasks/configurable-verification.md) (superseded by explicit technology workflows).
- [Persist workflow execution history](tasks/persist-workflow-history.md) (complete).
- [Recover interrupted Beads workflows](tasks/recover-interrupted-beads.md) (complete).

## Deliberately deferred

Do not build a general multi-work-item state engine, automatic workflow resume, or workflow-definition migration until a concrete product requirement justifies the added lifecycle and compatibility complexity. The current model is a local workflow run with read-only history and manual recovery.

Revisit this decision when at least one of these becomes a real requirement:

- One factory process must coordinate multiple independent work items concurrently.
- Interrupted runs must resume automatically or from a persisted checkpoint rather than be inspected and retried manually.
- Workflow definitions must change while existing runs continue, with prior approvals and evidence preserved or migrated safely.

Until then, keep recovery explicit and local; persisted run history remains diagnostic, not resumable state.
