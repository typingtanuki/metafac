# Close feature task

## Behavior

Closes the task after commit; skips when no task ID was created.

## Requirements and parameters

Requires selected provider and credentials. Failure after commit can leave task open.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
