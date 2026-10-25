# Roadmap

There are no proposed follow-ups currently listed. This file will hold unscheduled items based on current MVP limitations; entries are not promises of a release.

## Deliberately deferred

Do not build a general multi-work-item state engine, automatic workflow resume, or workflow-definition migration until a concrete product requirement justifies the added lifecycle and compatibility complexity. The current model is a local workflow run with read-only history and manual recovery.

Revisit this decision when at least one of these becomes a real requirement:

- One factory process must coordinate multiple independent work items concurrently.
- Interrupted runs must resume automatically or from a persisted checkpoint rather than be inspected and retried manually.
- Workflow definitions must change while existing runs continue, with prior approvals and evidence preserved or migrated safely.

Until then, keep recovery explicit and local; persisted run history remains diagnostic, not resumable state.
