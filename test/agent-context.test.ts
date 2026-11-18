import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkAgentContextFreshness, createAgentContextManifest } from "../src/integrations/agent-context.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "factory-context-"));
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "AGENTS.md"), "policy v1\n");
  await writeFile(join(root, "docs", "guide.md"), "guide v1\n");
  return root;
}

test("context manifest fingerprints declared files and detects changed and missing context", async () => {
  const root = await fixture();
  try {
    const manifest = await createAgentContextManifest(root, [{ path: "AGENTS.md" }, { path: "docs/guide.md" }, { path: "docs/missing.md", required: false }]);
    assert.equal(manifest.inputs[0]?.status, "available");
    assert.equal(manifest.inputs[2]?.status, "missing");
    assert.equal((await checkAgentContextFreshness(root, manifest)).status, "current");
    await writeFile(join(root, "AGENTS.md"), "policy v2\n");
    await rm(join(root, "docs", "guide.md"));
    const freshness = await checkAgentContextFreshness(root, manifest);
    assert.equal(freshness.status, "stale");
    assert.deepEqual(freshness.inputs.map(({ status }) => status), ["changed", "missing", "missing"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("context manifest surfaces required files missing at capture and rejects escapes", async () => {
  const root = await fixture();
  try {
    const manifest = await createAgentContextManifest(root, [{ path: "policy.md" }]);
    assert.equal(manifest.inputs[0]?.status, "missing");
    assert.equal((await checkAgentContextFreshness(root, manifest)).status, "incomplete");
    await assert.rejects(createAgentContextManifest(root, [{ path: "../outside" }]), /repository-relative/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
