import assert from "node:assert/strict";
import { test } from "node:test";
import { planArtifactCleanup } from "../src/workflow/artifact-retention.js";

const now = "2026-11-20T00:00:00.000Z";
const aged = "2026-11-01T00:00:00.000Z";

test("cleanup plans only expired, unreferenced, non-release artifacts", () => {
  const plan = planArtifactCleanup([
    { id: "expired", createdAt: aged, active: false, requiredForRelease: false, referencedByActiveRun: false },
    { id: "active", createdAt: aged, active: true, requiredForRelease: false, referencedByActiveRun: false },
    { id: "release", createdAt: aged, active: false, requiredForRelease: true, referencedByActiveRun: false },
    { id: "referenced", createdAt: aged, active: false, requiredForRelease: false, referencedByActiveRun: true },
    { id: "young", createdAt: now, active: false, requiredForRelease: false, referencedByActiveRun: false },
  ], { retentionMs: 7 * 24 * 60 * 60 * 1000, now });
  assert.deepEqual(plan.eligibleArtifactIds, ["expired"]);
  assert.deepEqual(plan.retained, { active: "active", release: "release-evidence", referenced: "active-reference", young: "not-expired" });
});

test("retention planner rejects duplicate IDs, future timestamps, and invalid policy", () => {
  const artifact = { id: "same", createdAt: aged, active: false, requiredForRelease: false, referencedByActiveRun: false };
  assert.throws(() => planArtifactCleanup([artifact, artifact], { retentionMs: 1, now }), /unique/);
  assert.throws(() => planArtifactCleanup([{ ...artifact, createdAt: "2026-12-01T00:00:00Z" }], { retentionMs: 1, now }), /creation time/);
  assert.throws(() => planArtifactCleanup([], { retentionMs: -1, now }), /retentionMs/);
});
