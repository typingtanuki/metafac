# Record append-only work-item events

`metafac/workflow/run-journal` stores ordered JSONL events separately from mutable work-item state and diagnostic workflow snapshots.

```ts
import { appendWorkItemRunEvent, readWorkItemRunEvents } from "metafac/workflow/run-journal";

await appendWorkItemRunEvent(workItemId, "stage.transition", {
  from: "implementation",
  to: "review",
});
await appendWorkItemRunEvent(workItemId, "tool.invocation", {
  tool: "pnpm test",
  exitCode: 0,
  outputReference: "logs/test-run-123",
});
const events = await readWorkItemRunEvents(workItemId); // validated append order
```

Supported event types: `stage.transition`, `tool.invocation`, `evidence.reference`, `approval.requested`, and `approval.decided`. The caller supplies event payloads; this API does not automatically observe workflow execution or approval state.

Each work item has a separate append-only file under `~/.software-factory/run-journal/` by default; `SOFTWARE_FACTORY_RUN_JOURNAL_DIR` overrides the directory. Directories are created with mode `0700`, new files with mode `0600`. A successful append is flushed with `fsync`. The journal is capped at 64 MiB and 100,000 events per work item; individual encoded events are capped at 16 KiB. Writes fail closed at these limits; events are never truncated or rewritten by the API.

The API redacts values for object keys matching secret, token, password, credential, authorization/auth, cookie, private-key, or API-key patterns. This is not a general secret detector: do not place credentials in free text or unrecognized fields. Values must be plain JSON, with bounded nesting, collection counts, keys, and strings. Reads validate schema, item identity, event size, and strictly increasing sequence.

Ordering and sequence allocation are serialized within one Node.js process. Use one writer process per work item; concurrent cross-process writers are unsupported. The journal is durable local evidence, not a tamper-proof or signed audit log; protect the directory and authorize the events at the host boundary. An append error after a partial filesystem failure can leave an incomplete tail, which is detected and requires operator inspection; do not retry blindly.
