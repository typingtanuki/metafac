# Check clean repository

## Behavior

Validates the target is a Git checkout with no staged, unstaged, or untracked changes.

## Requirements and parameters

Requires Git and a clean repository; failure stops before implementation.

Implementation: `src/workflow/steps/triage/clean-repository.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
