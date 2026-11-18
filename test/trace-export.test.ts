import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorkflowTraceExporter } from "../src/workflow/trace-export.js";

test("workflow trace bridge correlates steps and exports no event error payloads", () => {
  const records: unknown[] = [];
  const exportEvent = createWorkflowTraceExporter((record) => records.push(record));
  exportEvent({ type: "workflow.started", runId: "run-1", workflowName: "release", eventContext: { origin: "private-project" } });
  exportEvent({ type: "step.failed", runId: "run-1", workflowName: "release", stepName: "publish", attempt: 2, error: "token=super-secret", failureKind: "authorization-denied" });
  assert.equal(records.length, 2);
  const [run, step] = records as { traceId: string; spanId: string; parentSpanId?: string; status: string; attributes: Record<string, unknown> }[];
  assert.equal(run?.traceId, "run-1");
  assert.equal(step?.traceId, run?.traceId);
  assert.equal(step?.parentSpanId, run?.spanId);
  assert.equal(step?.status, "error");
  assert.equal(step?.attributes["workflow.error.present"], true);
  assert.equal(JSON.stringify(step).includes("super-secret"), false);
  assert.equal(step?.attributes["workflow.step.attempt"], 2);
});

test("trace sink is required", () => {
  assert.throws(() => createWorkflowTraceExporter(undefined as never), /sink/);
});
