import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createAdversarialReviewWorkflow, type AdversarialFinding, type ReviewCategory } from "../.metafac/scripts/adversarial-review-sample.js";
import { runWorkflow } from "../src/workflow/runner.js";

const git = promisify(execFile);
const categories: ReviewCategory[] = ["architecture", "security", "tests"];
const finding: AdversarialFinding = {
  id: "ARCH-1", category: "architecture", severity: "high", title: "Avoid duplicate state",
  evidence: "implementation.ts:1 stores a second copy of the state.", recommendation: "Reuse the existing state owner.",
};

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-adversarial-review-"));
  await writeFile(join(root, "implementation.ts"), "export const value = 1;\n");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

const options = (repositoryPath: string) => ({ repositoryPath, task: "Implement the feature safely." });

test("adversarial workflow reviews all categories and approves after bounded rework", async () => {
  const root = await repository();
  try {
    const reviewed: ReviewCategory[] = [];
    let reworkCalls = 0;
    const workflow = createAdversarialReviewWorkflow({
      maxReviewAttempts: 2,
      review: async (request) => {
        reviewed.push(request.category);
        return request.attempt === 1 && request.category === "architecture" ? [finding] : [];
      },
      rework: async () => {
        reworkCalls++;
        await writeFile(join(root, "implementation.ts"), "export const value = 2;\n");
      },
      escalate: async () => assert.fail("Resolved findings must not be escalated"),
    });
    const result = await runWorkflow(workflow, options(root), { output: "silent" });
    assert.deepEqual(reviewed, [...categories, ...categories]);
    assert.equal(reworkCalls, 1);
    assert.equal(result.metadata.get("adversarialReviewAttempt"), 2);
    assert.equal(result.metadata.get("adversarialReviewApproved"), true);
    assert.equal(result.metadata.get("adversarialReviewEscalated"), false);
    assert.equal((result.metadata.get("adversarialReviewHistory") as unknown[]).length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("exhausted review budget escalates findings without approving them", async () => {
  const root = await repository();
  try {
    let reviewCalls = 0;
    let reworkCalls = 0;
    let escalationFindings: AdversarialFinding[] = [];
    const workflow = createAdversarialReviewWorkflow({
      maxReviewAttempts: 2,
      review: async () => { reviewCalls++; return reviewCalls % 3 === 1 ? [finding] : []; },
      rework: async () => { reworkCalls++; },
      escalate: async (request) => { escalationFindings = request.findings; },
    });
    const result = await runWorkflow(workflow, options(root), { output: "silent" });
    assert.equal(reviewCalls, 6);
    assert.equal(reworkCalls, 1);
    assert.deepEqual(escalationFindings, [finding]);
    assert.equal(result.metadata.get("adversarialReviewApproved"), false);
    assert.equal(result.metadata.get("adversarialReviewEscalated"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("review output must be structured and category-consistent", async () => {
  const root = await repository();
  try {
    const workflow = createAdversarialReviewWorkflow({
      review: async () => [finding],
      rework: async () => undefined,
      escalate: async () => undefined,
    });
    await assert.rejects(runWorkflow(workflow, options(root), { output: "silent" }), /assigned to another category/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("review rejects concurrent source mutation and an invalid retry budget", async () => {
  const root = await repository();
  try {
    const workflow = createAdversarialReviewWorkflow({
      maxReviewAttempts: 1,
      review: async (request) => {
        if (request.category === "architecture") await writeFile(join(root, "implementation.ts"), "export const value = 99;\n");
        return [];
      },
      rework: async () => undefined,
      escalate: async () => undefined,
    });
    await assert.rejects(runWorkflow(workflow, options(root), { output: "silent" }), /Source changed during adversarial review/);
    assert.throws(() => createAdversarialReviewWorkflow({
      maxReviewAttempts: 0,
      review: async () => [],
      rework: async () => undefined,
      escalate: async () => undefined,
    }), /maxReviewAttempts must be an integer/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("approval rechecks the reviewed source snapshot before recording approval", async () => {
  const root = await repository();
  try {
    const workflow = createAdversarialReviewWorkflow({
      review: async () => [],
      rework: async () => undefined,
      escalate: async () => undefined,
    });
    const events: Array<{ type: string; stepName?: string }> = [];
    await assert.rejects(runWorkflow(workflow, options(root), {
      output: "silent",
      onEvent: (event) => {
        events.push(event);
        if (event.type === "step.completed" && event.stepName === "Adversarial review") {
          writeFileSync(join(root, "implementation.ts"), "export const value = 3;\n");
        }
      },
    }), /Source changed after review; approval is stale/);
    assert.ok(events.some((event) => event.type === "step.failed" && event.stepName === "Approved"));
    assert.ok(!events.some((event) => event.type === "workflow.succeeded"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
