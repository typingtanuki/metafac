# Check clean repository

## Behavior

Validates the target is a Git checkout with no staged, unstaged, or untracked changes. The check runs before implementation in the feature sample; it rejects pre-existing work rather than cleaning or saving it.

## Requirements and parameters

Requires Git and a clean repository; failure stops the workflow before implementation. This is an initial-state gate only: it does not authorize later changes or narrow what `git add -A` stages at commit time.

Implementation: `src/workflow/steps/triage/clean-repository.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
