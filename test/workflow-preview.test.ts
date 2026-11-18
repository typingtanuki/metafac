import assert from "node:assert/strict";
import { test } from "node:test";
import { previewWorkflow, simulateWorkflow } from "../src/workflow/preview.js";
import type { Workflow } from "../src/workflow/types.js";
import { createTestAction, createTestCheck } from "./workflow-contract-helpers.js";

function workflow(): Workflow<object> {
  return {
    name: "Preview",
    description: "Read-only graph inspection",
    startStep: "Review",
    steps: [
      { name: "Review", description: "Choose route", action: createTestAction("mutate"), next: { check: createTestCheck("approved", () => { throw new Error("gate executed"); }), onPass: "Publish", onFailure: "Fix" } },
      { name: "Publish", description: "Publish artifact", action: createTestAction("publish") },
      { name: "Fix", description: "Fix issue", action: createTestAction("fix"), next: "Review" },
      { name: "Unreachable", description: "Not connected", action: createTestAction("unreachable") },
    ],
  };
}

test("workflow preview reports unreachable steps and cycles without executing gates or actions", () => {
  const graph = workflow();
  const preview = previewWorkflow(graph);
  assert.deepEqual(preview.unreachableSteps, ["Unreachable"]);
  assert.deepEqual(preview.cycles, [["Review", "Fix"]]);
  assert.equal(preview.steps.length, 4);
  assert.equal(preview.executionLimit, 100);
  const simulation = simulateWorkflow(graph, { approved: true });
  assert.deepEqual(simulation, { visitedSteps: ["Review", "Publish"], status: "completed" });
});

test("workflow simulation requires explicit gate outcomes and stops at cycles", () => {
  const graph = workflow();
  assert.deepEqual(simulateWorkflow(graph), { visitedSteps: ["Review"], status: "needs-gate-outcome", nextGate: "approved" });
  const cycle = simulateWorkflow(graph, { approved: false });
  assert.deepEqual(cycle, { visitedSteps: ["Review", "Fix"], status: "cycle" });
});
