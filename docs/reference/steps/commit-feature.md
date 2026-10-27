# Commit feature

## Behavior

Stages target changes and creates a Conventional Commit, including task ID when available.

## Requirements and parameters

Requires Git identity and previously validated/reviewed source. Mutates target Git history.

Implementation: `src/workflow/steps/release/commit.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
