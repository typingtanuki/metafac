import assert from "node:assert/strict";
import { test } from "node:test";
import { approveReviewFindingsAction, createApproveFindingsStep, createFindingApprovalSwitch } from "../src/workflow/actions/approve-review-findings.js";
import { FINDINGS_APPROVED } from "../src/workflow/metadata.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import type { ReviewBeadOptions } from "../src/workflow/review-bead-types.js";

function context(): WorkflowContext { return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() }; }
const bead = { id: "factory-1", title: "Done", description: "Already implemented" };
const findings = [{ title: "Missing behavior", description: "The accepted behavior is absent." }];

test("findings require explicit operator approval and cancellation propagates", async () => {
  const ctx = context();
  await approveReviewFindingsAction(async (preview) => { assert.deepEqual(preview, findings); return false; }).execute({ repositoryPath: "/repo", bead, findings, context: ctx });
  assert.equal(ctx.metadata.get(FINDINGS_APPROVED), false);
  assert.match(String(createFindingApprovalSwitch.check({ repositoryPath: "/repo", bead, findings, context: { ...ctx, metadata: ctx.metadata } })), /not approved/);
  await approveReviewFindingsAction(async () => true).execute({ repositoryPath: "/repo", bead, findings, context: ctx });
  assert.equal(createFindingApprovalSwitch.check({ repositoryPath: "/repo", bead, findings, context: { ...ctx, metadata: ctx.metadata } }), true);
  const cancellation = Object.assign(new Error("cancelled"), { name: "ExitPromptError" });
  await assert.rejects(async () => approveReviewFindingsAction(async () => { throw cancellation; }).execute({ repositoryPath: "/repo", bead, findings, context: ctx }), { name: "ExitPromptError" });
});

test("rejected findings skip the side-effect step", async () => {
  let created = false;
  const workflow = {
    name: "Approval", description: "Approval precedes bead creation.", startStep: "Approve findings",
    steps: [
      createApproveFindingsStep(async () => false),
      { name: "Create finding beads", description: "Mutates Beads only after approval.", preExecutionSwitch: createFindingApprovalSwitch, action: { name: "Create", description: "test double", execute: () => { created = true; } } },
    ],
  } satisfies import("../src/workflow/types.js").Workflow<ReviewBeadOptions>;
  const result = await runWorkflow(workflow, { repositoryPath: "/repo", bead, findings });
  assert.equal(created, false);
  assert.equal(result.steps.at(-1)?.status, "skipped");
});
