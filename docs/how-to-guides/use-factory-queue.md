# Run bounded factory work queues

`createFactoryQueue` stores queue entries locally and exposes explicit enqueue, claim, heartbeat, complete, fail, cancel, and inspect operations. Queue entries refer to durable work-item IDs; the queue does not load or execute workflows itself.

```ts
import { createFactoryQueue } from "metafac/workflow/queue";

const queue = createFactoryQueue({
  maxConcurrentWorkers: 2,
  leaseMs: 60_000,
  maxAttempts: 3,
  retryDelayMs: 5_000,
});

const queued = await queue.enqueue({ workItemId, idempotencyKey: "request-42" });
const job = await queue.claim("worker-1");
if (job) {
  try {
    await runAuthorizedWorkItem(job.workItemId);
    await queue.complete(job.id, job.lease!.token);
  } catch {
    await queue.fail(job.id, job.lease!.token, true);
  }
}
```

The default file is `~/.software-factory/queue.json`; set `SOFTWARE_FACTORY_QUEUE_FILE` or `filePath` to select another path. Each entry has a stable ID, referenced work-item ID, idempotency key, status, attempt count, availability time, cancellation state, and optional worker lease. Duplicate enqueue with the same key and work-item ID returns the existing entry; binding that key to another work item fails. State writes use temporary files and atomic replacement. New directories request mode `0700` and temporary records use mode `0600`. Queue policy settings are persisted with the store; opening the same file under different limits or retry settings fails closed.

`maxConcurrentWorkers` limits active leases for this queue configuration. `claim` assigns a random lease token; `heartbeat` extends it. An expired lease is reclaimed on the next queue operation, requeued while attempts remain, or marked failed after the attempt limit. `fail` requires the caller to classify retryability; retries use the configured delay. Queued cancellation is immediate. Running cancellation sets a request flag and becomes terminal only when the worker acknowledges completion/failure or its lease expires.

The queue serializes operations across clients **within one Node.js process only**. Do not share one queue file across processes or hosts; cross-process locking, distributed scheduling, and durable worker cancellation are not implemented. A lease timeout does not stop the old worker. Its external operation may still complete, so a replacement worker can duplicate side effects; lease tokens fence queue updates, not external systems. Make work idempotent and inspect uncertain mutations before retrying. `get` may reclaim expired leases and therefore can update state. The queue is capped at 10,000 entries and 16 MiB; it does not prune terminal history automatically.

The caller must authorize queue mutations, validate the referenced work item, heartbeat long-running work, and handle failures. This API is a durable single-process scheduler, not an exactly-once execution system. See [work-item state](use-work-items.md), [mutation recovery](../reference/mutation-retries.md), and the [capability index](../reference/capabilities.md).

For a read-only operator summary, pass the queue and the same runtime schemas used for persisted work items to `readFactoryFleet` from `metafac/workflow/fleet`. It joins queue snapshots with validated work-item records and reports queued/running/blocked/manual/completed/unknown, stage, pending approval IDs, and expired leases (`stale: true`). Expired leases and missing/corrupt records are shown as unknown; the projection does not recover leases, mutate records, execute work, or grant permissions. It omits corrupt work-item records because their stage, status, and approval data cannot be trusted; a queue-only missing record remains visible as unknown.

```ts
import { readFactoryFleet } from "metafac/workflow/fleet";

const rows = await readFactoryFleet(queue, workItemSchemas);
```
