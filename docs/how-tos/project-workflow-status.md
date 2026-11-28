---

id: "project-workflow-status"
title: "Project diagnostic workflow status"
revision: 2
trailingNewlines: 1
description: "How-to for Project diagnostic workflow status; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Project diagnostic workflow status

Use `metafac::workflow_presentation::project_workflow_status` to reduce one event stream to diagnostic status, step evidence, blockers, persistence warnings, and read-only suggestions:

```rust
use metafac::workflow::WorkflowRunEvent;
use metafac::workflow_presentation::project_workflow_status;

let events: Vec<WorkflowRunEvent> = load_events_for_one_run();
let projection = project_workflow_status(&events)?;
println!("{:?}", projection.status);
```

The projection is diagnostic, not an authorization decision or durable run record. `terminal_event_observed` only means the supplied stream contains a terminal event. An empty stream produces unknown status. Streams must identify one run and workflow.

Progress previews can describe conditional alternatives; a selected next step comes only from a recorded route event. Blockers summarize observed failure or cancellation; warnings distinguish persistence failures from workflow outcomes. Diagnostics are bounded and sanitized for display.

Suggested actions are read-only investigation hints, not commands or approvals. Inspect persisted run state separately; a persistence warning means that snapshot may be stale. Neither projection nor persisted history proves external side effects or authorizes recovery. The event stream exists only as long as the caller retains it; this operation is not a workflow-step adapter.
