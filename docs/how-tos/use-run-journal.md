---

id: "use-run-journal"
title: "Record append-only work-item events"
revision: 2
trailingNewlines: 1
description: "How-to for Record append-only work-item events; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Record append-only work-item events

The Rust counterpart is `metafac::work_item_journal`, not a `workflow` subpath. Its direct functions append and read bounded JSONL events separately from mutable work-item state and workflow diagnostics. They are not workflow-step adapters.

```rust
use metafac::work_item_journal::{
    append_work_item_run_event, read_work_item_run_events, WorkItemRunEventType,
};
use serde_json::{json, Map};

let mut payload = Map::new();
payload.insert("from".into(), json!("implementation"));
payload.insert("to".into(), json!("review"));
append_work_item_run_event(
    &work_item_id,
    WorkItemRunEventType::StageTransition,
    payload,
)?;
let events = read_work_item_run_events(&work_item_id)?;
```

Supported types are stage transition, tool invocation, evidence reference, approval requested, and approval decided. Payloads are caller-supplied; this API does not observe workflow execution or approval state. Storage defaults to `~/.software-factory/run-journal/`; `SOFTWARE_FACTORY_RUN_JOURNAL_DIR` overrides it. The journal is capped at 64 MiB and 100,000 events per item, with 16 KiB per event; writes fail closed at limits.

Sensitive-looking object keys are redacted, but this is not a general secret detector: never put credentials in free text or unrecognized fields. Values must be bounded JSON. Reads validate schema, item identity, event size, and increasing sequence. Serialization is within one process; use one writer process per work item. This local journal is not tamper-proof or signed audit evidence. Protect it and authorize events at the host boundary. Partial-write failures can leave an incomplete tail requiring operator inspection; do not retry blindly.
