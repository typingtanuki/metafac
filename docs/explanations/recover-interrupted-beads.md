---

id: "recover-interrupted-beads"
title: "Recover interrupted Beads workflows"
revision: 3
trailingNewlines: 0
description: "Historical record of interrupted-workflow recovery behavior; not a current retry or authorization policy."
quadrant: explanation
---

# Recover interrupted Beads workflows

> Historical record: this describes a completed recovery plan for the former TypeScript workflow. It is not a current retry or authorization policy; see the current [mutation and recovery contracts](../reference/mutation-retries.md) and [work-item guide](../how-tos/use-work-items.md).

**Status:** Complete.

## Problem

The factory creates a Beads issue before implementation and closes it after commit. Cancellation or a later failure can leave the issue open, including when the code commit succeeded but the close command failed.

## Scope

Checkpoint Beads and commit references immediately after irreversible operations. Make finding creation idempotent across retries with a deterministic external reference, and make feature-bead closure verify current state before retrying. Run history must surface partial completion and manual, inspect-before-changing recovery commands; never auto-close or modify issues as recovery.

## Acceptance criteria

- Workflow history records Bead/commit/finding IDs immediately after creation and records feature-bead closure.
- Repeating an exact feature prompt reuses its matching open issue; a matching closed feature issue is reported for inspection instead of duplicated.
- Repeating a finding review detects existing findings by stable external reference instead of creating duplicates.
- Repeating feature-bead closure checks current Beads status and skips issues already closed.
- Failed or interrupted runs show how to inspect the commit and issue; recovery is manual and makes no automatic Beads changes.
- Tests cover failure midway through finding creation and a close operation that succeeds remotely but returns an error.
