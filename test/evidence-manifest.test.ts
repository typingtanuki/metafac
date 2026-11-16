import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { checkEvidenceManifest, createEvidenceManifest } from "../src/integrations/evidence-manifest.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";

const git = promisify(execFile);

test("evidence detects changed artifacts and source independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-evidence-"));
  try {
    await git("git", ["init", "-q"], { cwd: root });
    await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "init"], { cwd: root });
    await writeFile(join(root, ".gitignore"), "artifact.bin\n");
    const artifact = join(root, "artifact.bin");
    await writeFile(artifact, "first");
    const sourceFingerprint = await workingTreeFingerprint(root);
    const manifest = await createEvidenceManifest(root, { sourceFingerprint, runId: "run-1", task: "build", tool: { name: "gradle", version: "8" }, command: { file: "gradle", args: ["build"] }, result: { exitCode: 0 }, artifactPaths: [artifact] });
    assert.equal(await checkEvidenceManifest(root, manifest), true);
    await writeFile(artifact, "different");
    assert.match(String(await checkEvidenceManifest(root, manifest)), /artifact changed/);
    await writeFile(join(root, "source.kt"), "changed");
    assert.match(String(await checkEvidenceManifest(root, manifest)), /source is stale/);
    await assert.rejects(createEvidenceManifest(root, { ...manifest, artifactPaths: [artifact] }), /Source does not match/);
    assert.match(String(await checkEvidenceManifest(root, { ...manifest, artifacts: [{ path: artifact, sha256: "bad" }] })), /invalid/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
