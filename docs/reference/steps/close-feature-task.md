# Close feature task

## Behavior

Closes the task after commit; skips when no task ID was created.

## Requirements and parameters

Requires selected provider and credentials. Failure after commit can leave task open.

Implementation: `src/workflow/steps/triage/feature-task-tracker.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
