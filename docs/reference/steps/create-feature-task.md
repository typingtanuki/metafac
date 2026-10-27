# Create feature task

## Behavior

Creates the supplied feature task through the selected tracker and records its ID for commit/closure; skipped if no tracker was selected. This mutates the selected local Beads workspace or configured external tracker.

## Requirements and parameters

Uses the feature request and selected tracker; provider credentials/configuration are required when selected. The caller must authorize task creation in the selected project/workspace and the task content before running the step.

Implementation: `src/workflow/steps/triage/feature-task-tracker.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
