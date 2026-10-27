# Detect task tracker

## Behavior

Selects configured tracker, Jira environment configuration, or detected Beads tracker.

## Requirements and parameters

Reads target `.software-factory.json` and environment. Remote providers require credentials; no tracker is a supported skip.

Implementation: `src/workflow/steps/signal/task-tracker-detection.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
