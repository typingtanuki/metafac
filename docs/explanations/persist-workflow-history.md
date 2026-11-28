---

id: "persist-workflow-history"
title: "Persist workflow execution history"
revision: 3
trailingNewlines: 0
description: "Historical record of the earlier run-history prototype; consult current Rust references for supported persistence behavior."
quadrant: explanation
---

# Persist workflow execution history

> Historical record: this documents the earlier TypeScript run-store contract and paths, not current Rust persistence behavior. See the current [library API](../reference/library-api.md), [workflow composition guide](../how-tos/compose-workflows.md), and [work-item guide](../how-tos/use-work-items.md).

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

## Durability boundary

Run files are bounded, per-user diagnostic snapshots, not an audit ledger, event log, artifact store, or resumable execution record. `PersistedWorkflowRun` is the JSON record contract. It retains run identity and outcome, timestamps, step attempt statuses/errors, the workflow-definition fingerprint, the selected persistence policy, and an allowlisted metadata subset.

`runWorkflow` may attach caller-supplied `eventContext` to transient `WorkflowRunEvent` values. This context is not written to run files and does not add audit-ledger, signature, or tamper-evidence guarantees.

- **Workflow/source identity:** the fingerprint identifies graph shape. Persisted snapshots do not pin dependencies, tool versions, or external system state; callers may report tool versions on transient events.
- **Inputs and outputs:** raw workflow inputs and arbitrary step outputs are not persisted. Only explicitly allowlisted metadata survives, including selected Beads/task-tracker/commit references, model provider/model identifiers, review outcomes, and validation evidence.
- **Authorization and outcome:** recorded review decisions describe the supported review stages, not a general operator authorization. Workflow and step statuses describe the latest observed result, not proof that every external side effect completed exactly once.
- **Secrets and retention:** prompts, model runtime objects, reviewer feedback, arbitrary metadata, and credentials are excluded; diagnostic errors are redacted and truncated. The local store retains at most 100 runs.

Cross-process lookup on the same user account is supported for diagnosis. Cross-machine/audit retention, portable artifacts, and restart/resume are not requirements; therefore no storage port, append-only event contract, or generic artifact contract is added. If those requirements change, define a separate versioned storage and artifact contract with explicit idempotency and recovery semantics rather than expanding this snapshot.
