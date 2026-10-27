# Detect Beads

## Behavior

Checks the selected repository for a Beads workspace and records availability.

## Requirements and parameters

Runs repository-scoped `bd where --json`; `bd` unavailable/no workspace means optional tracking is disabled.

Implementation: `src/workflow/steps/signal/beads-detection.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
