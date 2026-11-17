import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  signArtifact,
  verifyArtifactSignature,
  type ArtifactSignatureRuntime,
  type SignArtifactOptions,
} from "../src/integrations/artifact-signatures.js";
import {
  ARTIFACT_SIGNATURE_VERIFICATION_RESULTS,
  ARTIFACT_SIGNING_RESULTS,
  createArtifactSignatureVerificationStep,
  createArtifactSigningStep,
} from "../src/workflow/steps/release/artifact-signatures.js";
import type { WorkflowActionRuntime } from "../src/workflow/types.js";

const temporaryDirectories: string[] = [];
const image = `registry.example.com/team/app@sha256:${"a".repeat(64)}`;
const trust = {
  kind: "keyless" as const,
  certificateIdentity: "https://github.com/example/app/.github/workflows/release.yml@refs/heads/main",
  oidcIssuer: "https://token.actions.githubusercontent.com",
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-signatures-test-"));
  temporaryDirectories.push(root);
  await writeFile(join(root, "package.tgz"), "package bytes");
  await writeFile(join(root, "signature.bundle"), "bundle bytes");
  await writeFile(join(root, "cosign.pub"), "public key");
  return root;
}

function successfulRunner(calls: string[][] = []): ArtifactSignatureRuntime {
  return {
    async run({ args }) {
      calls.push([...args]);
      return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 1, tail: ["Verified OK"] };
    },
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test("authorizes a digest-bound package signature and retains its Sigstore bundle", async () => {
  const root = await fixture();
  let authorized: unknown;
  const calls: string[][] = [];
  const runtime: ArtifactSignatureRuntime = {
    async run({ args }) {
      calls.push([...args]);
      const bundlePath = args[3];
      if (!bundlePath) throw new Error("Cosign bundle output path is missing");
      await writeFile(bundlePath, "bundle output");
      return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 1, tail: [] };
    },
  };
  const result = await signArtifact({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "package.bundle",
  }, async (request) => { authorized = request; return "allow"; }, runtime);

  const expectedDigest = createHash("sha256").update("package bytes").digest("hex");
  assert.deepEqual(authorized, {
    operation: "sign-blob",
    artifact: { kind: "blob", path: "package.tgz", sha256: expectedDigest },
    bundlePath: "package.bundle",
  });
  assert.equal(result.artifactSha256, expectedDigest);
  assert.equal(result.bundleSha256, createHash("sha256").update("bundle output").digest("hex"));
  assert.equal(await readFile(join(root, "package.bundle"), "utf8"), "bundle output");
  assert.deepEqual(calls[0]?.slice(0, 3), ["sign-blob", "--yes", "--bundle"]);
  assert.equal(calls[0]?.[4], join(root, "package.tgz"));
});

test("requires explicit authorization and never invokes Cosign after denial", async () => {
  const root = await fixture();
  let invoked = false;
  const options: SignArtifactOptions = {
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "package.bundle",
  };
  await assert.rejects(signArtifact(options, async () => "deny", {
    async run() { invoked = true; return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] }; },
  }), /not authorized/u);
  assert.equal(invoked, false);
});

test("signs only digest-pinned container references after authorizing the exact image digest", async () => {
  const root = await fixture();
  let authorized: unknown;
  const calls: string[][] = [];
  const result = await signArtifact({ kind: "container", repositoryPath: root, imageReference: image }, async (request) => {
    authorized = request;
    return "allow";
  }, successfulRunner(calls));
  assert.deepEqual(authorized, { operation: "sign-container", artifact: { kind: "container", imageReference: image, digest: "a".repeat(64) } });
  assert.deepEqual(calls[0], ["sign", "--yes", image]);
  assert.equal(result.artifactSha256, "a".repeat(64));
  await assert.rejects(signArtifact({ kind: "container", repositoryPath: root, imageReference: "registry.example.com/team/app:latest" }, async () => "allow", successfulRunner()), /pinned to a lowercase SHA-256 digest/u);
});

test("verifies a blob signature only with the exact expected keyless identity and issuer", async () => {
  const root = await fixture();
  const calls: string[][] = [];
  const result = await verifyArtifactSignature({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "signature.bundle", trust,
  }, successfulRunner(calls));
  assert.equal(result.signatureVerified, true);
  assert.deepEqual(calls[0]?.slice(0, 7), [
    "verify-blob", "--bundle", join(root, "signature.bundle"), "--certificate-identity", trust.certificateIdentity,
    "--certificate-oidc-issuer", trust.oidcIssuer,
  ]);
  assert.equal(calls[0]?.at(-1), join(root, "package.tgz"));
  await assert.rejects(verifyArtifactSignature({
    kind: "container", repositoryPath: root, imageReference: image,
    trust: { kind: "keyless", certificateIdentity: "", oidcIssuer: trust.oidcIssuer },
  }, successfulRunner()), /certificate identity is required/u);
  await assert.rejects(verifyArtifactSignature({
    kind: "container", repositoryPath: root, imageReference: image,
    trust: { kind: "keyless", certificateIdentity: trust.certificateIdentity, oidcIssuer: "" },
  }, successfulRunner()), /OIDC issuer is required/u);
});
test("verifies digest-pinned container signatures with explicit keyless trust", async () => {
  const root = await fixture();
  const calls: string[][] = [];
  const result = await verifyArtifactSignature({ kind: "container", repositoryPath: root, imageReference: image, trust }, successfulRunner(calls));
  assert.equal(result.signatureVerified, true);
  assert.equal(result.artifactSha256, "a".repeat(64));
  assert.deepEqual(calls[0], [
    "verify", "--certificate-identity", trust.certificateIdentity,
    "--certificate-oidc-issuer", trust.oidcIssuer, image,
  ]);
});

test("a timed-out container signature can be reconciled by verifying the exact image digest", async () => {
  const root = await fixture();
  let signaturePresent = false;
  let signCalls = 0;
  let verificationCalls = 0;
  const runtime: ArtifactSignatureRuntime = {
    async run({ args }) {
      if (args[0] === "sign") {
        signCalls++;
        signaturePresent = true;
        return { exitCode: 1, timedOut: true, outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] };
      }
      verificationCalls++;
      return {
        exitCode: signaturePresent ? 0 : 1,
        outputFile: "/tmp/cosign.log",
        lineCount: 1,
        tail: [],
      };
    },
  };

  await assert.rejects(
    signArtifact({ kind: "container", repositoryPath: root, imageReference: image }, async () => "allow", runtime),
    /remote signature state may be unknown/u,
  );
  const result = await verifyArtifactSignature({
    kind: "container",
    repositoryPath: root,
    imageReference: image,
    trust,
  }, runtime);

  assert.equal(result.signatureVerified, true);
  assert.equal(result.artifactSha256, "a".repeat(64));
  assert.equal(signCalls, 1);
  assert.equal(verificationCalls, 1);
});

test("a Cosign launch failure is definitive and does not claim an unknown signature write", async () => {
  const root = await fixture();
  let calls = 0;
  await assert.rejects(
    signArtifact({ kind: "container", repositoryPath: root, imageReference: image }, async () => "allow", {
      async run() {
        calls++;
        return { exitCode: 1, launchErrorCode: "ENOENT", outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] };
      },
    }),
    /no signature write was attempted/u,
  );
  assert.equal(calls, 1);
});

test("refuses to overwrite an existing blob signature bundle", async () => {
  const root = await fixture();
  await writeFile(join(root, "already.bundle"), "keep me");
  let invoked = false;
  await assert.rejects(signArtifact({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "already.bundle",
  }, async () => { invoked = true; return "allow"; }, successfulRunner()), /already exists/u);
  assert.equal(invoked, false);
  assert.equal(await readFile(join(root, "already.bundle"), "utf8"), "keep me");
});

test("uses a contained public key for blob verification and reports a rejected signature", async () => {
  const root = await fixture();
  const calls: string[][] = [];
  const rejected = await verifyArtifactSignature({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "signature.bundle",
    trust: { kind: "public-key", publicKeyPath: "cosign.pub" },
  }, {
    async run({ args }) {
      calls.push([...args]);
      return { exitCode: 1, outputFile: "/tmp/cosign.log", lineCount: 1, tail: ["verification failed"] };
    },
  });
  assert.equal(rejected.signatureVerified, false);
  assert.match(rejected.summary, /exited with code 1/u);
  assert.deepEqual(calls[0]?.slice(0, 4), ["verify-blob", "--bundle", join(root, "signature.bundle"), "--key"]);
  assert.equal(calls[0]?.[4], join(root, "cosign.pub"));
});

test("rejects artifact mutation during signature verification", async () => {
  const root = await fixture();
  await assert.rejects(verifyArtifactSignature({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "signature.bundle", trust,
  }, {
    async run() {
      await writeFile(join(root, "package.tgz"), "changed package bytes");
      return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] };
    },
  }), /changed during verification/u);
});

test("signature workflow steps record evidence and fail closed on verification errors", async () => {
  const root = await fixture();
  const metadata = new Map<string, unknown>();
  const actionRuntime = { workflowContext: { metadata } } as unknown as WorkflowActionRuntime;
  const signingStep = createArtifactSigningStep(async () => "allow", {
    async run({ args }) {
      const bundlePath = args[3];
      if (!bundlePath) throw new Error("Cosign bundle output path is missing");
      await writeFile(bundlePath, "bundle output");
      return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] };
    },
  });
  const signingAction = signingStep.action;
  assert.ok(signingAction);
  await signingAction.run({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "package.bundle",
  }, {}, actionRuntime);
  assert.equal((metadata.get(ARTIFACT_SIGNING_RESULTS) as Array<{ kind: string }>)[0]?.kind, "blob");

  const verificationStep = createArtifactSignatureVerificationStep({
    async run() { return { exitCode: 1, outputFile: "/tmp/cosign.log", lineCount: 0, tail: [] }; },
  });
  const verificationAction = verificationStep.action;
  assert.ok(verificationAction);
  await assert.rejects(Promise.resolve(verificationAction.run({
    kind: "blob", repositoryPath: root, artifactPath: "package.tgz", bundlePath: "signature.bundle", trust,
  }, {}, actionRuntime)), /verification failed/u);
  assert.equal((metadata.get(ARTIFACT_SIGNATURE_VERIFICATION_RESULTS) as Array<{ signatureVerified: boolean }>)[0]?.signatureVerified, false);
  assert.deepEqual(signingAction.describe().effects, ["local-execution", "local-write", "remote-write"]);
});
