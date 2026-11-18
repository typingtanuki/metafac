# Export workflow lifecycle traces

`createWorkflowTraceExporter(sink)` adapts `runWorkflow` lifecycle events into immutable trace records for a caller-owned OpenTelemetry exporter. Pass the returned callback as `onEvent`; records carry a deterministic 32-hex trace ID derived from the run ID and deterministic 16-hex span IDs, with step spans parented to the run span.

```ts
import { runWorkflow } from "metafac/workflow/runner";
import { createWorkflowTraceExporter } from "metafac/workflow/trace-export";

await runWorkflow(workflow, input, {
  onEvent: createWorkflowTraceExporter((record) => otelAdapter.export(record)),
});
```

The bridge exports lifecycle names, sanitized workflow/step names, attempt/status, and failure kind. It never exports raw error text, arbitrary event context, task prompts, tool inputs, or secrets. Hash-derived IDs preserve correlation without exporting caller run IDs. It is an adapter, not an OpenTelemetry SDK: callers must map records to their SDK, instrument subprocess/provider operations separately, and configure exporter transport, sampling, retention, and access controls.
