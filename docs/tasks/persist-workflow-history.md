# Persist workflow execution history

**Status:** Complete.

## Problem

Workflow metadata and step output exist only during a process run. After interruption, users have to infer progress from the repository and optional Beads issue.

## Scope

The runner now creates a persistent `WorkflowContext` with run identity, timestamps, step attempts, terminal status, and mutable step metadata. It stores an allowlisted subset of metadata and Beads/commit references locally; prompts, model runtime objects, reviewer feedback, and arbitrary metadata are not written. Only the selected provider/model identifier is retained.

## Acceptance criteria

- Consumers can query recent runs with the exported `recentWorkflowRuns` utility and identify completed, skipped, running, or failed step attempts; no CLI history command is provided.
- Records support diagnosing an interrupted run without pretending it can safely resume automatically.
- Records are atomically updated under `~/.software-factory/runs/` by default (override with `SOFTWARE_FACTORY_RUNS_DIR`), private to the user, and capped at 100. These paths remain intentional; no migration is planned.
- Prompts, model runtime objects, and arbitrary metadata are excluded; only the selected provider/model identifier is retained, and common credential patterns are redacted from truncated error messages.
- Persistence failures warn and do not change workflow outcomes by default. `runWorkflow(..., { persistenceFailurePolicy: "required" })` rejects on run-history or action-checkpoint failures; successful records include the selected policy. Required mode cannot undo external side effects already performed by the failing action.
