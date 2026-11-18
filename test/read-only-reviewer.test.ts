import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";
import { piModelKey, REVIEWER_MODEL, QUALITY_REVIEW_FEEDBACK, REVIEW_APPROVED } from "../src/workflow/metadata.js";
import { reviewFeatureAction } from "../src/workflow/actions/review-feature.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const execFileAsync = promisify(execFile);

test("separate read-only reviewer surfaces a seeded defect without changing source", async () => {
  const repositoryPath = await mkdtemp(join(tmpdir(), "metafac-reviewer-"));
  try {
    await execFileAsync("git", ["init", "-q"], { cwd: repositoryPath });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repositoryPath });
    await execFileAsync("git", ["config", "user.email", "test@example.invalid"], { cwd: repositoryPath });
    const source = "export function divide(total: number, count: number) { return total / count; }\n";
    await writeFile(join(repositoryPath, "bug.ts"), source);
    await execFileAsync("git", ["add", "bug.ts"], { cwd: repositoryPath });
    await execFileAsync("git", ["commit", "-qm", "seed defect"], { cwd: repositoryPath });
    const modelContext = { model: { id: "independent-reviewer" }, modelRuntime: {} };
    const context: WorkflowContext = {
      id: "review-test",
      workflowName: "Seeded review",
      startedAt: new Date().toISOString(),
      status: "running",
      steps: [],
      metadata: new Map([[piModelKey(REVIEWER_MODEL), modelContext]]),
    };
    const before = await workingTreeFingerprint(repositoryPath);
    const action = reviewFeatureAction("quality", async (_prompt, path) => {
      const candidate = await readFile(join(path, "bug.ts"), "utf8");
      return candidate.includes("count: number") && candidate.includes("total / count")
        ? "CHANGES_REQUIRED: division by zero is not handled"
        : "OK";
    });
    await invokeAction(action, { prompt: "Implement division", repositoryPath }, context);
    assert.equal(context.metadata.get(REVIEW_APPROVED), false);
    assert.deepEqual(context.metadata.get(QUALITY_REVIEW_FEEDBACK), ["CHANGES_REQUIRED: division by zero is not handled"]);
    assert.equal(await workingTreeFingerprint(repositoryPath), before);
    assert.equal(await readFile(join(repositoryPath, "bug.ts"), "utf8"), source);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});
