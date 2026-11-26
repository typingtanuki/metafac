# Project diagnostic workflow status

Use `projectWorkflowStatus` to reduce one `WorkflowRunEvent` stream to a current status, step evidence, blockers, persistence warnings, and read-only suggestions:

```ts
import { projectWorkflowStatus } from "metafac/workflow/presentation";
import type { WorkflowRunEvent } from "metafac/workflow/types";

const events: WorkflowRunEvent[] = [];
const projection = projectWorkflowStatus(events);
```

The projection is diagnostic, not an authorization decision or a durable run record. `statusAuthority` is always `event-stream-diagnostic`; `terminalEventObserved` means only that the supplied stream contains a terminal event. An empty stream produces `unknown`. Streams must identify one run and workflow.

`nextStepPreview` comes from a progress event and may describe conditional alternatives. `selectedNextStep` comes only from a recorded route event. `blockers` summarize observed step/workflow failure or cancellation; `warnings` keep run-persistence failures distinct from workflow outcomes. Diagnostics are bounded and sanitized for display.

`nextPermittedActions` is always empty: workflow events do not grant permission to retry, deploy, publish, or otherwise mutate state. `suggestedActions` are read-only investigation hints, not commands or approvals. For current durable state, inspect the persisted run separately; persistence warnings mean that snapshot may be stale. Neither the event projection nor persisted history proves external side effects or authorizes recovery.

The event stream exists only as long as the caller retains it unless the caller stores it. The runner's persisted history is a bounded diagnostic snapshot, not an audit ledger or exactly-once checkpoint. See [workflow persistence](compose-workflows.md#persist-run-status), [execution and authorization boundaries](compose-workflows.md#execution-and-authorization-boundaries), and [mutation recovery contracts](../reference/mutation-retries.md).
