import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRegistryPlugin } from "../src/plugins/registry.js";

const registryMetadata = {
  name: "@example/metafac-plugin",
  version: "1.2.3",
  description: "Example plugin",
  repository: { url: "https://example.test/repo.git" },
  time: { "1.2.3": "2026-11-18T12:00:00.000Z" },
  maintainers: [{ name: "maintainer" }],
  dist: { integrity: `sha512-${"A".repeat(88)}`, attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } } },
  metafac: { apiVersion: 2, entrypoint: "./index.js", effects: ["read-only"], credentials: [], requiredTools: [] },
};

test("registry discovery returns bounded provenance, maintenance, compatibility, and effects evidence", async () => {
  let args: string[] = [];
  const summary = await resolveRegistryPlugin("@example/metafac-plugin", "/tmp/project", async (command, cwd) => {
    args = command;
    assert.equal(cwd, "/tmp/project");
    return { stdout: JSON.stringify(registryMetadata) };
  });
  assert.deepEqual(args, ["view", "@example/metafac-plugin", "--json"]);
  assert.equal(summary.packageName, "@example/metafac-plugin");
  assert.equal(summary.repository, "https://example.test/repo.git");
  assert.equal(summary.publishedAt, "2026-11-18T12:00:00.000Z");
  assert.equal(summary.provenance, "attestation-present");
  assert.equal(summary.metafac.apiVersion, 2);
  assert.deepEqual(summary.metafac.effects, ["read-only"]);
});

test("registry discovery does not claim missing provenance evidence", async () => {
  const metadata = { ...registryMetadata, dist: { integrity: registryMetadata.dist.integrity } };
  const summary = await resolveRegistryPlugin("@example/metafac-plugin", "/tmp/project", async () => ({ stdout: JSON.stringify(metadata) }));
  assert.equal(summary.provenance, "not-reported");
});
