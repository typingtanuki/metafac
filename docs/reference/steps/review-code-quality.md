# Review code quality

## Behavior

Reviews implementation quality and returns approval or feedback to development.

## Requirements and parameters

Uses reviewer model and current source snapshot. Shares a five-failure retry budget with request review.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
