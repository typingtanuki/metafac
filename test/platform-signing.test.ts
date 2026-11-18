import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planPlatformSigning, signPlatformArtifact } from "../src/integrations/platform-signing.js";

async function fixture() {
  const repositoryPath = await mkdtemp(join(tmpdir(), "metafac-platform-signing-"));
  await writeFile(join(repositoryPath, "unsigned.apk"), "unsigned package");
  await writeFile(join(repositoryPath, "signed.apk"), "signed package");
  return { repositoryPath, cleanup: () => rm(repositoryPath, { recursive: true, force: true }) };
}

test("platform signing authorizes exact digest and destination without exposing credentials", async () => {
  const { repositoryPath, cleanup } = await fixture();
  try {
    const plan = await planPlatformSigning({ platform: "android", repositoryPath, artifactPath: "unsigned.apk", destination: "https://play.google.com/console" });
    let signCalls = 0;
    const signed = await signPlatformArtifact(plan, {
      async authorize(request) { assert.equal(request.artifactSha256, plan.artifactSha256); assert.equal(request.destination, plan.destination); return true; },
      async sign() { signCalls++; return { signedArtifactPath: "signed.apk", signatureEvidence: "certificate-sha256:abc" }; },
      async verify() { return true; },
    });
    assert.equal(signed.outcome, "signed");
    assert.equal(signCalls, 1);
    assert.notEqual(signed.signedArtifactSha256, plan.artifactSha256);
    const denied = await signPlatformArtifact(plan, {
      async authorize() { return false; },
      async sign() { throw new Error("must not sign"); },
      async verify() { return false; },
    });
    assert.equal(denied.outcome, "denied");
  } finally {
    await cleanup();
  }
});

test("platform signing fails on digest drift and incomplete signature verification", async () => {
  const { repositoryPath, cleanup } = await fixture();
  try {
    const plan = await planPlatformSigning({ platform: "windows", repositoryPath, artifactPath: "unsigned.apk", destination: "https://downloads.example.test/app" });
    await writeFile(join(repositoryPath, "unsigned.apk"), "replaced artifact");
    await assert.rejects(signPlatformArtifact(plan, {
      async authorize() { return true; },
      async sign() { return { signedArtifactPath: "signed.apk", signatureEvidence: "sig" }; },
      async verify() { return true; },
    }), /changed after planning/u);
    const fresh = await planPlatformSigning({ platform: "apple", repositoryPath, artifactPath: "unsigned.apk", destination: "https://testflight.apple.com" });
    const incomplete = await signPlatformArtifact(fresh, {
      async authorize() { return true; },
      async sign() { return { signedArtifactPath: "signed.apk", signatureEvidence: "not-verified" }; },
      async verify() { return false; },
    });
    assert.equal(incomplete.outcome, "incomplete");
  } finally {
    await cleanup();
  }
});
