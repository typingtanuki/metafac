# Recover interrupted Beads workflows

**Status:** Proposed; not scheduled.

## Problem

The factory creates a Beads issue before implementation and closes it after commit. Cancellation or a later failure can leave the issue open, including when the code commit succeeded but the close command failed.

## Scope

Use the bead ID already stored in commit subjects and/or durable workflow records to help an operator determine whether an open issue belongs to an interrupted factory run. Offer safe, explicit recovery rather than silently closing issues.

## Acceptance criteria

- Recovery can distinguish an uncommitted failed run from a committed-but-not-closed run.
- The user can inspect the relevant commit and issue before taking action.
- Recovery never closes or modifies a bead without explicit policy or user authorization.
