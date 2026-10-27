# Develop feature

## Behavior

Invokes developer model to implement request; retries include review feedback.

## Requirements and parameters

Needs request, target repository, developer model. Modifies files in target checkout.

Implementation: `src/workflow/steps/code/develop-feature.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
