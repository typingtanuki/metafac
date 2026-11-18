import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planDependencyUpdate } from "../src/integrations/dependency-updates.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const checks = ["integrity", "license", "vulnerability", "tests"].map((name) => ({ name, passed: true, evidence: `${name} report sha256:${"a".repeat(64)}` }));

test("dependency update plan binds changed lockfile digests and requires exception approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-dependency-update-"));
  try {
    await writeFile(join(root, "package.json"), '{"name":"fixture"}\n');
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const result = await planDependencyUpdate({
      repositoryPath: root,
      manifests: ["package.json"],
      lockfiles: [{ path: "pnpm-lock.yaml", previousSha256: digest("old lockfile") }],
      checks,
      exceptions: [{ rule: "license-exception", reason: "Reviewed vendor license" }],
    });
    assert.equal(result.readyForReview, false);
    assert.equal(result.lockfileDigests[0]!.changed, true);
    assert.match(result.pullRequest.body, /Not ready/u);
    const approved = await planDependencyUpdate({
      repositoryPath: root,
      manifests: ["package.json"],
      lockfiles: [{ path: "pnpm-lock.yaml", previousSha256: digest("old lockfile") }],
      checks,
      exceptions: [{ rule: "license-exception", reason: "Reviewed vendor license", approvedBy: "maintainer@example.test" }],
    });
    assert.equal(approved.readyForReview, true);
    assert.match(approved.pullRequest.body, /maintainer@example\.test/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dependency update evidence rejects failed or incomplete checks and paths outside the repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-dependency-update-"));
  try {
    await writeFile(join(root, "package.json"), "{}\n");
    await writeFile(join(root, "lock.json"), "updated\n");
    const base = {
      repositoryPath: root,
      manifests: ["package.json"],
      lockfiles: [{ path: "lock.json", previousSha256: digest("old") }],
      checks,
    };
    const failed = await planDependencyUpdate({ ...base, checks: checks.map((check) => ({ ...check, passed: check.name !== "vulnerability" })) });
    assert.equal(failed.readyForReview, false);
    await assert.rejects(planDependencyUpdate({ ...base, checks: checks.filter(({ name }) => name !== "license") }), /requires integrity, license, vulnerability, and tests/u);
    await assert.rejects(planDependencyUpdate({ ...base, manifests: ["../"] }), /repository-contained/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
