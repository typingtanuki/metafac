# Close feature task

## Behavior

Closes the task ID created or recovered by the preceding task step after commit; skips when no task ID was recorded. This mutates the selected local Beads workspace or configured external tracker.

## Requirements and parameters

Requires the selected provider and its credentials. The caller must authorize closure of the recorded task. Failure after commit can leave the task open; inspect or safely retry closure rather than recreating the task.

Implementation: `src/workflow/steps/triage/feature-task-tracker.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
