import assert from "node:assert/strict";
import { test } from "node:test";
import { submitCiFailureFollowUp } from "../src/workflow/ci-feedback.js";

const sha = "a".repeat(40);
const request = { pullRequestId: "42", expectedHeadSha: sha, title: "Repair CI failure" };
const checks = (state: "success" | "failure" | "pending", checkedSha = sha, currentHeadSha = sha) => ({
  state, checkedSha, currentHeadSha,
  checks: [{ name: "unit-tests", state: state === "failure" ? "failure" as const : state === "pending" ? "pending" as const : "success" as const }],
});

test("CI follow-up rejects stale heads and separately authorizes exact-SHA mutation", async () => {
  let authorized = 0;
  let created = 0;
  const runtime = {
    authorize: async (value: { headSha: string; failedChecks: readonly string[] }) => { authorized++; return value.headSha === sha; },
    createFollowUp: async (value: { headSha: string; failedChecks: readonly string[] }) => { created++; assert.equal(value.headSha, sha); return "task-9"; },
  };
  const stale = await submitCiFailureFollowUp({ ...request, checks: checks("failure", sha, "b".repeat(40)) }, runtime);
  assert.equal(stale.status, "stale");
  assert.equal(authorized, 0);
  const createdResult = await submitCiFailureFollowUp({ ...request, checks: checks("failure") }, runtime);
  assert.equal(createdResult.status, "created");
  assert.equal(createdResult.followUpId, "task-9");
  assert.equal(created, 1);
  assert.equal(authorized, 1);
});

test("CI follow-up leaves passing and pending results unchanged and honors denial", async () => {
  const noOp = { authorize: async () => { assert.fail("must not authorize"); }, createFollowUp: async () => { assert.fail("must not create"); } };
  assert.equal((await submitCiFailureFollowUp({ ...request, checks: checks("success") }, noOp)).status, "not-needed");
  assert.equal((await submitCiFailureFollowUp({ ...request, checks: checks("pending") }, noOp)).status, "pending");
  const denied = await submitCiFailureFollowUp({ ...request, checks: checks("failure") }, { authorize: async () => false, createFollowUp: async () => "unexpected" });
  assert.equal(denied.status, "denied");
});
