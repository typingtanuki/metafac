---

id: "use-factory-queue"
title: "Run bounded factory work queues"
revision: 2
trailingNewlines: 1
description: "How-to for Run bounded factory work queues; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run bounded factory work queues

`metafac::workflow_queue::WorkflowQueue` is a durable local queue of work-item IDs; it does not load or execute workflows. Queue and fleet APIs are direct operations, not workflow-step adapters.

```rust
use metafac::workflow_queue::{QueueOptions, WorkflowQueue};

let queue = WorkflowQueue::open(QueueOptions {
    max_concurrent_workers: 2,
    lease_ms: 60_000,
    max_attempts: 3,
    retry_delay_ms: 5_000,
    ..QueueOptions::default()
})?;
let queued = queue.enqueue(&work_item_id, "request-42")?;
let job = queue.claim("worker-1")?;
if let Some(job) = job {
    let lease = job.lease.as_ref().expect("claimed item has a lease");
    match run_authorized_work_item(&job.work_item_id) {
        Ok(()) => { queue.complete(&job.id, &lease.token)?; }
        Err(_) => { queue.fail(&job.id, &lease.token, true)?; }
    }
}
```

The default file is `~/.software-factory/queue.json`; `SOFTWARE_FACTORY_QUEUE_FILE` or `file_path` selects another path. Duplicate enqueue with the same key and work-item ID returns the existing entry; binding a key to a different item fails. State is atomically replaced; Unix directories request mode `0700` and files mode `0600`. Queue settings are persisted and mismatches fail closed.

Claims assign lease tokens; heartbeats extend leases. Expired leases are reclaimed on a later operation, requeued while attempts remain or marked failed at the limit. `fail` requires caller retryability classification. Queued cancellation is immediate; running cancellation requests cancellation but does not stop the worker. `get` may reclaim leases and mutate state.

Synchronization is within one process only. This is not a distributed queue: no cross-process/host locking, distributed scheduling, or durable worker cancellation. A lease timeout does not stop the old worker; external side effects may be duplicated, and lease tokens fence queue updates only. Make work idempotent and inspect uncertain mutations before retrying. The queue is capped at 10,000 entries and 16 MiB and does not prune terminal history. Callers authorize mutations and validate work items.

For a read-only fleet snapshot, `workflow_fleet::read_factory_fleet` joins queue records with validated work items:

```rust
use chrono::Utc;
use metafac::workflow_fleet::read_factory_fleet;

let rows = read_factory_fleet(&queue, &store, &schemas, Utc::now())?;
```

It reports queued/running/blocked/manual/completed/unknown states, stage, pending approvals, and stale leases without mutating records or granting permissions. Corrupt work items are omitted because their status cannot be trusted; missing queue-linked records remain visible as unknown.
