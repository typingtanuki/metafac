---

id: "use-work-items"
title: "Persist and resume work items"
revision: 2
trailingNewlines: 1
description: "How-to for Persist and resume work items; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Persist and resume work items

Rust callers can persist explicit, schema-validated work items through `metafac::workflow_work_items::WorkItemStore`. Unlike a workflow runner, this module stores caller-provided JSON; it does not execute actions or own input/artifact schemas.

Implement `WorkItemSchemas` validators for inputs, declared artifacts, and (if applicable) allowed stages. Use `WorkItemStore::create`, then reload with `read` and update using the observed revision. Updates reject stale revisions.

The store also supports pausing an item for approval with `request_approval` and resolving it with `decide_approval`. The host must authenticate the reviewer and obtain evidence digests from trusted sources; the store persists supplied labels and digests but does not establish identity, validate external evidence, or grant authorization. Updates to one item must be serialized by the host.

Records are durable versioned JSON, separate from diagnostic workflow history. The store has no automatic resume engine: the caller loads the current stage and artifacts and decides what is safe to run. Do not persist secrets or sensitive prompts. See [`metafac::workflow_work_items`](../../rust/src/workflow_work_items.rs).
