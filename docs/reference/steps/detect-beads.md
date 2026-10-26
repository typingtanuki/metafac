# Detect Beads

## Behavior

Checks the selected repository for a Beads workspace and records availability.

## Requirements and parameters

Runs repository-scoped `bd where --json`; `bd` unavailable/no workspace means optional tracking is disabled.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
