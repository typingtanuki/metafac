# Detect task tracker

## Behavior

Selects configured tracker, Jira environment configuration, or detected Beads tracker.

## Requirements and parameters

Reads target `.software-factory.json` and environment. Remote providers require credentials; no tracker is a supported skip.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
