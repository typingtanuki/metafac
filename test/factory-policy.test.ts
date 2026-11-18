import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFactoryPolicy, runWithFactoryPolicy } from "../src/integrations/factory-policy.js";

const current = {
  version: 2,
  workflowDefaults: { maxAttempts: 3, timeoutMs: 60_000, requiredChecks: ["tests", "lint"] },
  approvedTools: ["runUnitTests"],
  networkPolicy: { mode: "allowlist", allowedHosts: ["registry.npmjs.org"] },
  artifactRetentionDays: 30,
  reviewGates: { requireHumanBeforeRelease: true, requireHumanForHighRisk: true },
};

test("version one policy migrates explicitly into the strict current schema", () => {
  const migrated = parseFactoryPolicy({
    version: 1,
    defaults: { maxAttempts: 2, timeoutMs: 30_000 },
    allowedTools: ["runUnitTests"],
    network: { enabled: true, hosts: ["registry.npmjs.org"] },
    retentionDays: 14,
    requireReview: true,
  });
  assert.deepEqual(migrated, {
    version: 2,
    workflowDefaults: { maxAttempts: 2, timeoutMs: 30_000, requiredChecks: [] },
    approvedTools: ["runUnitTests"],
    networkPolicy: { mode: "allowlist", allowedHosts: ["registry.npmjs.org"] },
    artifactRetentionDays: 14,
    reviewGates: { requireHumanBeforeRelease: true, requireHumanForHighRisk: true },
  });
  assert.deepEqual(parseFactoryPolicy(current), current);
});

test("invalid, unknown, and unsupported policy never reaches execution", async () => {
  let calls = 0;
  const run = async () => { calls++; return "started"; };
  await assert.rejects(runWithFactoryPolicy({ ...current, unexpected: true }, run), /Unrecognized key/u);
  await assert.rejects(runWithFactoryPolicy({ ...current, version: 3 }, run), /Unsupported factory policy version/u);
  await assert.rejects(runWithFactoryPolicy({ ...current, networkPolicy: { mode: "allowlist", allowedHosts: [] } }, run), /requires at least one approved host/u);
  await assert.rejects(runWithFactoryPolicy({
    version: 1,
    defaults: { maxAttempts: 2, timeoutMs: 30_000 },
    allowedTools: [],
    network: { enabled: true },
    retentionDays: 14,
    requireReview: true,
  }, run), /requires at least one approved host/u);
  assert.equal(calls, 0);
});
