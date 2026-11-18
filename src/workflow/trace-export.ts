import { createHash } from "node:crypto";
import type { WorkflowRunEvent } from "./types.js";

export type WorkflowTraceRecord = Readonly<{
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  status: "ok" | "error" | "unset";
  attributes: Readonly<Record<string, string | number | boolean>>;
}>;
export type WorkflowTraceSink = (record: WorkflowTraceRecord) => void;

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 200) || "unknown";
}

/** Converts workflow lifecycle events into low-cardinality trace records without exporting event payloads or error text. */
export function createWorkflowTraceExporter(sink: WorkflowTraceSink): (event: WorkflowRunEvent) => void {
  if (typeof sink !== "function") throw new Error("Workflow trace sink must be a function");
  return (event) => {
    const workflow = "workflowName" in event ? event.workflowName : "unknown";
    const stepName = "stepName" in event ? event.stepName : undefined;
    const traceId = createHash("sha256").update(event.runId).digest("hex").slice(0, 32);
    const runSpanId = createHash("sha256").update(`run:${event.runId}`).digest("hex").slice(0, 16);
    const spanId = stepName ? createHash("sha256").update(`${event.runId}:${safeName(stepName)}:${"attempt" in event ? event.attempt : 0}`).digest("hex").slice(0, 16) : runSpanId;
    const status = event.type.endsWith("failed") || event.type.endsWith("cancelled") ? "error" : event.type.endsWith("succeeded") || event.type.endsWith("completed") || event.type.endsWith("skipped") ? "ok" : "unset";
    const attributes: Record<string, string | number | boolean> = {
      "workflow.name": safeName(workflow),
      "workflow.event": event.type,
    };
    if (stepName) attributes["workflow.step.name"] = safeName(stepName);
    if ("attempt" in event) attributes["workflow.step.attempt"] = event.attempt;
    if ("status" in event) attributes["workflow.step.status"] = event.status;
    if ("failureKind" in event && event.failureKind) attributes["workflow.failure.kind"] = event.failureKind;
    if ("error" in event) attributes["workflow.error.present"] = true;
    sink(Object.freeze({
      name: event.type,
      traceId: event.runId,
      spanId,
      ...((stepName || event.type === "workflow.started") ? { parentSpanId: stepName ? runSpanId : undefined } : {}),
      status,
      attributes: Object.freeze(attributes),
    }));
  };
}
