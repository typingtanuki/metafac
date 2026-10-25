import assert from "node:assert/strict";
import { test } from "node:test";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow } from "../src/workflow/types.js";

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
