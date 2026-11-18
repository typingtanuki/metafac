import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseContainerImage } from "../src/integrations/container-release.js";

const image = `sha256:${"a".repeat(64)}`;
const sbom = `sha256:${"b".repeat(64)}`;
const plan = { sourceRevision: "c".repeat(40), destination: "registry.example.test/team/app:1.2.3", buildDefinition: "https://example.test/build-types/container-v1" };
function runtime(overrides: Partial<Parameters<typeof releaseContainerImage>[1]> = {}) {
  return {
    async build() { return { sourceRevision: plan.sourceRevision, imageDigest: image, sbomDigest: sbom }; },
    async scan(digest: string) { return { passed: true, scannedDigest: digest }; },
    async sign(digest: string) { return { signedDigest: digest, signatureEvidence: "cosign-bundle-sha256:abc" }; },
    async authorize() { return true; },
    async push(_plan: unknown, digest: string) { return { pushedDigest: digest }; },
    ...overrides,
  };
}

test("container release binds build, scan, signature, authorization, and push to one digest", async () => {
  const authorized: string[] = [];
  const result = await releaseContainerImage(plan, runtime({
    async authorize(_plan, digest, sbomDigest) { authorized.push(digest, sbomDigest); return true; },
  }));
  assert.equal(result.outcome, "published");
  assert.equal(result.pushedDigest, image);
  assert.deepEqual(authorized, [image, sbom]);
});

test("container release blocks mismatched evidence and reports ambiguous push without retry", async () => {
  await assert.rejects(releaseContainerImage(plan, runtime({
    async build() { return { sourceRevision: "d".repeat(40), imageDigest: image, sbomDigest: sbom }; },
  })), /different source revision/u);
  await assert.rejects(releaseContainerImage(plan, runtime({
    async scan() { return { passed: true, scannedDigest: sbom }; },
  })), /different image digest/u);
  await assert.rejects(releaseContainerImage(plan, runtime({
    async sign() { return { signedDigest: sbom, signatureEvidence: "wrong" }; },
  })), /different image digest/u);
  let calls = 0;
  const unknown = await releaseContainerImage(plan, runtime({
    async push() { calls++; throw new Error("registry connection lost after request"); },
  }));
  assert.equal(unknown.outcome, "unknown");
  assert.equal(calls, 1);
});

test("container release denial never pushes", async () => {
  let calls = 0;
  const result = await releaseContainerImage(plan, runtime({
    async authorize() { return false; },
    async push() { calls++; return { pushedDigest: image }; },
  }));
  assert.equal(result.outcome, "denied");
  assert.equal(calls, 0);
});
