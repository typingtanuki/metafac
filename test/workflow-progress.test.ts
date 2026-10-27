import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow, WorkflowRunEvent } from "../src/workflow/types.js";

async function capture(workflow: Workflow<object>): Promise<string[]> {
  const output: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => output.push(args.map(String).join(" "));
  try { await runWorkflow(workflow); }
  finally { console.log = log; console.error = error; }
  return output;
}
const progress = (output: string[]) => output.filter((line) => line.includes("Progress"));

test("linear execution shows boundary names and advances the header", async () => {
  const output = progress(await capture({
    name: "Linear progress", description: "Two steps.", startStep: "First",
    steps: [
      { name: "First", description: "First step.", action: { name: "First", description: "No-op.", execute: () => {} }, next: "Last" },
      { name: "Last", description: "Last step.", action: { name: "Last", description: "No-op.", execute: () => {} } },
    ],
  }));
  assert.deepEqual(output, [
    "[workflow] Progress — Previous: Start of workflow | Current: First | Next: Last",
    "[workflow] Progress — Previous: First | Current: Last | Next: End of workflow",
    "[workflow] Progress — Previous: First | Current: Last | Next: Workflow completed",
  ]);
  assert.ok(!output.some((line) => /\u001b/.test(line)));
});

test("conditional transition previews both branches and the next header follows the chosen branch", async () => {
  const workflow = (pass: boolean): Workflow<object> => ({
    name: "Branch progress", description: "Selects one branch.", startStep: "Check",
    steps: [
      { name: "Check", description: "Branches.", action: { name: "Check", description: "No-op.", execute: () => {} }, next: { check: { name: "Decision", description: "Chooses a branch.", check: () => pass ? true : "not approved" }, onPass: "Passed", onFailure: "Rejected" } },
      { name: "Passed", description: "Pass path.", action: { name: "Passed", description: "No-op.", execute: () => {} } },
      { name: "Rejected", description: "Failure path.", action: { name: "Rejected", description: "No-op.", execute: () => {} } },
    ],
  });
  const passed = progress(await capture(workflow(true)));
  assert.match(passed[0]!, /Next: If Decision passes: Passed; otherwise: Rejected/);
  assert.match(passed[1]!, /Previous: Check \| Current: Passed \| Next: End of workflow/);
  const rejected = progress(await capture(workflow(false)));
  assert.match(rejected[1]!, /Previous: Check \| Current: Rejected \| Next: End of workflow/);
});

test("retry and skipped-step headers reflect actual execution order and attempts", async () => {
  let reviews = 0;
  const retryWorkflow: Workflow<object> = {
    name: "Retry progress", description: "Routes one failed review back to development.", startStep: "Develop",
    steps: [
      { name: "Develop", description: "Implementation.", action: { name: "Develop", description: "No-op.", execute: () => {} }, next: "Review" },
      { name: "Review", description: "First attempt fails.", action: { name: "Review", description: "Counts attempts.", execute: () => { reviews++; } }, next: { check: { name: "Review decision", description: "Retries once.", check: () => reviews > 1 ? true : "retry" }, onPass: "Done", onFailure: "Develop" } },
      { name: "Done", description: "Completes.", action: { name: "Done", description: "No-op.", execute: () => {} } },
    ],
  };
  const retryHeaders = progress(await capture(retryWorkflow));
  assert.ok(retryHeaders.some((line) => line.includes("Previous: Review | Current: Develop (attempt 2) | Next: Review")));
  assert.ok(retryHeaders.some((line) => line.includes("Previous: Develop | Current: Review (attempt 2) | Next: If Review decision passes: Done; otherwise: Develop")));

  const skipWorkflow: Workflow<object> = {
    name: "Skip progress", description: "Skips an optional step.", startStep: "Optional",
    steps: [
      { name: "Optional", description: "Skipped.", preExecutionSwitch: { name: "Skip", description: "Not needed.", check: () => "Not needed." }, action: { name: "Optional", description: "Must not run.", execute: () => assert.fail("skipped action ran") }, next: "Next" },
      { name: "Next", description: "Continues.", action: { name: "Next", description: "No-op.", execute: () => {} } },
    ],
  };
  const skipHeaders = progress(await capture(skipWorkflow));
  assert.match(skipHeaders[0]!, /Previous: Start of workflow \| Current: Optional \| Next: Next/);
  assert.match(skipHeaders[1]!, /Previous: Optional \| Current: Next \| Next: End of workflow/);
});

test("failed terminal steps update the header with no next step", async () => {
  const output: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => output.push(args.map(String).join(" "));
  try {
    await assert.rejects(runWorkflow({
      name: "Failure progress", description: "Fails in its only step.", startStep: "Stop",
      steps: [{ name: "Stop", description: "Throws.", action: { name: "Stop", description: "Throws.", execute: () => { throw new Error("stop"); } } }],
    }), /stop/);
  } finally { console.log = log; console.error = error; }
  assert.ok(progress(output).some((line) => line.includes("Previous: Start of workflow | Current: Stop | Next: End of workflow")));
  assert.ok(progress(output).some((line) => line.includes("Previous: Start of workflow | Current: Stop | Next: Workflow failed")));
});
test("structured runner events preserve execution order for skips, routing, and completion", async () => {
  const events: WorkflowRunEvent[] = [];
  const workflow: Workflow<object> = {
    name: "Structured events",
    description: "Reports its runtime state without console parsing.",
    startStep: "Optional",
    steps: [
      {
        name: "Optional",
        description: "Skips but still routes.",
        preExecutionSwitch: { name: "Skip", description: "Not needed.", check: () => "Not needed." },
        action: { name: "Must not run", description: "Skipped.", execute: () => assert.fail("skipped action ran") },
        next: { check: { name: "Route", description: "Chooses destination.", check: () => true }, onPass: "Finish", onFailure: "Finish" },
      },
      { name: "Finish", description: "Completes.", action: { name: "Finish", description: "No-op.", execute: () => {} } },
    ],
  };

  await runWorkflow(workflow, {}, { output: "silent", onEvent: (event) => events.push(event) });
  assert.deepEqual(events.map(({ type }) => type), [
    "workflow.started",
    "workflow.progress",
    "step.started",
    "step.skipped",
    "step.routed",
    "step.completed",
    "workflow.progress",
    "step.started",
    "step.completed",
    "workflow.progress",
    "workflow.succeeded",
  ]);
  const skipped = events.find((event) => event.type === "step.skipped");
  assert.ok(skipped?.type === "step.skipped");
  if (skipped?.type === "step.skipped") assert.equal(skipped.reason, "Not needed.");
});

test("structured runner failure events include step and workflow error details", async () => {
  const events: WorkflowRunEvent[] = [];
  await assert.rejects(runWorkflow({
    name: "Structured failure",
    description: "Reports the failing action.",
    startStep: "Fail",
    steps: [{ name: "Fail", description: "Throws.", action: { name: "Fail", description: "Throws.", execute: () => { throw new Error("provider unavailable"); } } }],
  }, {}, { output: "silent", onEvent: (event) => events.push(event) }), /provider unavailable/);

  const stepFailure = events.find((event) => event.type === "step.failed");
  assert.deepEqual(stepFailure && stepFailure.type === "step.failed"
    ? { stepName: stepFailure.stepName, error: stepFailure.error }
    : undefined, { stepName: "Fail", error: "provider unavailable" });
  const workflowFailure = events.find((event) => event.type === "workflow.failed");
  assert.ok(workflowFailure?.type === "workflow.failed" && workflowFailure.error.includes('failed at step "Fail"'));
});

test("a pre-aborted signal cancels before any step starts", async () => {
  const controller = new AbortController();
  controller.abort();
  const events: WorkflowRunEvent[] = [];
  let actionRuns = 0;
  const workflow: Workflow<object> = {
    name: "Pre-cancelled",
    description: "Must not start a step.",
    startStep: "Start",
    steps: [{ name: "Start", description: "Must not run.", action: { name: "Action", description: "Counts execution.", execute: () => { actionRuns++; } } }],
  };
  await assert.rejects(
    runWorkflow(workflow, {}, { output: "silent", signal: controller.signal, onEvent: (event) => events.push(event) }),
    (error) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(actionRuns, 0);
  assert.ok(!events.some((event) => event.type === "step.started"));
  assert.ok(events.some((event) => event.type === "workflow.cancelled"));
});

test("cancellation during a non-interruptible action waits for it and prevents later steps", async () => {
  const controller = new AbortController();
  const events: WorkflowRunEvent[] = [];
  let resolveAction!: () => void;
  let startAction!: () => void;
  const actionPromise = new Promise<void>((resolve) => { resolveAction = resolve; });
  const started = new Promise<void>((resolve) => { startAction = resolve; });
  let nextStepRuns = 0;
  const workflow: Workflow<object> = {
    name: "In-flight cancellation",
    description: "Waits for the active action before stopping the graph.",
    startStep: "Slow action",
    steps: [
      { name: "Slow action", description: "Cannot be interrupted.", action: { name: "Wait", description: "Waits for external work.", execute: ({ signal }) => {
        assert.equal(signal, controller.signal);
        startAction();
        return actionPromise;
      } }, next: "Must not run" },
      { name: "Must not run", description: "Cancellation prevents this action.", action: { name: "Next", description: "Counts execution.", execute: () => { nextStepRuns++; } } },
    ],
  };
  const execution = runWorkflow(workflow, {}, { output: "silent", signal: controller.signal, onEvent: (event) => events.push(event) });
  await started;
  controller.abort();
  resolveAction();
  await assert.rejects(execution, (error) => error instanceof Error && error.name === "AbortError");
  assert.equal(nextStepRuns, 0);
  assert.ok(events.some((event) => event.type === "step.cancelled" && event.stepName === "Slow action"));
  assert.ok(events.some((event) => event.type === "workflow.cancelled"));
});
