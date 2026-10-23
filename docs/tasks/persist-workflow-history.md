# Persist workflow execution history

**Status:** Proposed; not scheduled.

## Problem

Workflow metadata and step output exist only during a process run. After interruption, users have to infer progress from the repository and optional Beads issue.

## Scope

Define a small local record of run identity, step transitions, selected model, bead ID when present, and terminal status. Keep prompt and model output storage privacy-conscious and configurable; do not persist sensitive credentials.

## Acceptance criteria

- Users can identify which steps completed or failed for a run.
- Records support diagnosing an interrupted run without pretending it can safely resume automatically.
- Sensitive values are excluded, and retention/cleanup behavior is documented.
