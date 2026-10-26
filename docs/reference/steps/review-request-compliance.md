# Review request compliance

## Behavior

Checks implementation against the requested behavior; rejection routes back to development.

## Requirements and parameters

Uses reviewer model, request, and source snapshot; both review approvals must cover same source.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
