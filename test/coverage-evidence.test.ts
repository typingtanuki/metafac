import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { parseCoverageEvidence } from "../src/integrations/coverage-evidence.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";

const git = promisify(execFile);
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-coverage-"));
  await writeFile(join(root, ".gitignore"), "coverage.info\n");
  await writeFile(join(root, "src.ts"), "export const value = 1;\n");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture"], { cwd: root });
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("coverage result binds report digest, source, scope, total and changed-line metrics", async () => {
  const { root, cleanup } = await fixture();
  try {
    await writeFile(join(root, "coverage.info"), "TN:\nSF:src.ts\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nend_of_record\n");
    const sourceFingerprint = await workingTreeFingerprint(root);
    const result = await parseCoverageEvidence({ repositoryPath: root, reportPath: "coverage.info", sourceFingerprint, changedLines: { "src.ts": [1, 2] } });
    assert.equal(result.metric, "line-total");
    assert.deepEqual(result.scope, ["src.ts"]);
    assert.deepEqual(result.lineCoverage, { covered: 1, total: 2, percentage: 50 });
    assert.deepEqual(result.changedLineCoverage, { covered: 1, total: 2, percentage: 50 });
    assert.match(result.reportSha256, /^[a-f0-9]{64}$/u);
    assert.equal(result.sourceFingerprint, sourceFingerprint);
  } finally {
    await cleanup();
  }
});

test("coverage parser rejects stale source, missing changed lines, and malformed records", async () => {
  const { root, cleanup } = await fixture();
  try {
    const reportPath = join(root, "coverage.info");
    await writeFile(reportPath, "SF:src.ts\nDA:1,1\nend_of_record\n");
    const sourceFingerprint = await workingTreeFingerprint(root);
    await assert.rejects(parseCoverageEvidence({ repositoryPath: root, reportPath: "coverage.info", sourceFingerprint, changedLines: { "src.ts": [2] } }), /not present in LCOV/u);
    await assert.rejects(parseCoverageEvidence({ repositoryPath: root, reportPath: "coverage.info", sourceFingerprint: "stale" }), /stale/u);
    await writeFile(reportPath, "DA:1,1\n");
    const newFingerprint = await workingTreeFingerprint(root);
    await assert.rejects(parseCoverageEvidence({ repositoryPath: root, reportPath: "coverage.info", sourceFingerprint: newFingerprint }), /before source record/u);
  } finally {
    await cleanup();
  }
});
