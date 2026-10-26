# Commit feature

## Behavior

Stages target changes and creates a Conventional Commit, including task ID when available.

## Requirements and parameters

Requires Git identity and previously validated/reviewed source. Mutates target Git history.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
