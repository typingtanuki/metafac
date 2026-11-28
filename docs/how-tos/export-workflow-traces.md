---

id: "export-workflow-traces"
title: "Export workflow lifecycle traces"
revision: 2
trailingNewlines: 1
description: "How-to for Export workflow lifecycle traces; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Export workflow lifecycle traces

`metafac::workflow_trace_export::export_workflow_event` projects a `WorkflowRunEvent` into a `WorkflowTraceRecord` and sends it to a caller-implemented `WorkflowTraceSink`. Connect it to the caller-owned `WorkflowRunOptions::on_event` callback, adapting sink ownership/concurrency to the host. This is a projection utility, not an OpenTelemetry SDK or a workflow step adapter.

Records include lifecycle event type, sanitized workflow and step names, attempt, status, failure kind, and an `error_present` flag. They omit event payload and error text. The trace ID is the run ID; span IDs are deterministic SHA-256-derived identifiers, with step spans parented to the run span. Treat run IDs as potentially identifying metadata when configuring downstream export.

Callers can map records to an OpenTelemetry SDK or another trace backend, and remain responsible for transport, sampling, retention, access control, and instrumentation of subprocess/provider operations. For workflow composition, the host can export lifecycle events from its own runner integration; the Rust crate provides no workflow-step adapter.
