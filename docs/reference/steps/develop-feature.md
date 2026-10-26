# Develop feature

## Behavior

Invokes developer model to implement request; retries include review feedback.

## Requirements and parameters

Needs request, target repository, developer model. Modifies files in target checkout.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). Included in the [workflow catalog](../README.md).
