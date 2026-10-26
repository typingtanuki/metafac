# Create feature task

## Behavior

Creates the feature task through the selected tracker and records its ID for commit/closure.

## Requirements and parameters

Uses feature request and selected tracker; skipped if no tracker. Provider credentials/config required when selected.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
