import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, test } from "node:test";
import {
  createSlsaProvenance,
  IN_TOTO_STATEMENT_TYPE,
  SLSA_PROVENANCE_TYPE,
  verifySlsaProvenance,
  type CreateSlsaProvenanceOptions,
  type SlsaProvenanceStatement,
} from "../src/integrations/slsa-provenance.js";
import { createSlsaProvenanceStep, SLSA_PROVENANCE_RESULTS } from "../src/workflow/steps/release/slsa-provenance.js";
import type { WorkflowActionRuntime } from "../src/workflow/types.js";

const temporaryDirectories: string[] = [];
const sourceUri = "https://github.com/example/mobile-app";
const builderId = "https://ci.example.com/builders/kmp";
const buildType = "https://ci.example.com/buildtypes/gradle-kmp-apk/v1";
const externalParameters = { task: "assembleDebug", variant: "debug" };
const signer = { kind: "keyless" as const, certificateIdentity: "https://github.com/example/mobile-app/.github/workflows/build.yml@refs/heads/main", oidcIssuer: "https://token.actions.githubusercontent.com" };

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-slsa-test-"));
  temporaryDirectories.push(root);
  execFileSync("git", ["init", root], { stdio: "ignore" });
  execFileSync("git", ["-C", root, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", root, "config", "user.name", "Test"]);
  await writeFile(join(root, ".gitignore"), "*.bundle\nprovenance.json\n");
  await writeFile(join(root, "app.apk"), "test apk bytes");
  execFileSync("git", ["-C", root, "add", ".gitignore", "app.apk"]);
  execFileSync("git", ["-C", root, "commit", "-m", "fixture"], { stdio: "ignore" });
  return root;
}

function options(root: string): CreateSlsaProvenanceOptions {
  return {
    repositoryPath: root,
    artifactPaths: ["app.apk"],
    sourceUri,
    builderId,
    buildType,
    externalParameters,
    invocationId: "run-123",
    startedOn: "2025-01-01T10:00:00Z",
    finishedOn: "2025-01-01T10:01:00Z",
  };
}

async function signedBundle(root: string, statement: SlsaProvenanceStatement): Promise<string> {
  const bundlePath = join(root, "attestation.bundle");
  await writeFile(bundlePath, JSON.stringify({
    dsseEnvelope: {
      payloadType: "application/vnd.in-toto+json",
      payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
      signatures: [{ sig: "fixture-signature" }],
    },
  }));
  return bundlePath;
}

function successfulCosign(calls: string[][] = []) {
  return {
    async run({ args }: { args: readonly string[] }) {
      calls.push([...args]);
      return { exitCode: 0, outputFile: "/tmp/cosign.log", lineCount: 1, tail: ["Verified OK"] };
    },
  };
}

async function verifyInput(root: string, bundlePath: string) {
  return {
    repositoryPath: root,
    artifactPath: "app.apk",
    bundlePath: relative(root, bundlePath),
    sourceUri,
    builderId,
    buildType,
    externalParameters,
    signatureTrust: signer,
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("creates SLSA v1 provenance bound to a clean source commit and artifact digest", async () => {
  const root = await repository();
  const result = await createSlsaProvenance(options(root));
  assert.equal(result.statement._type, IN_TOTO_STATEMENT_TYPE);
  assert.equal(result.statement.predicateType, SLSA_PROVENANCE_TYPE);
  assert.equal(result.statement.subject[0]?.name, "app.apk");
  assert.match(result.statement.subject[0]?.digest.sha256 ?? "", /^[a-f0-9]{64}$/);
  assert.equal(result.statement.predicate.buildDefinition.externalParameters.task, "assembleDebug");
  assert.equal(result.statement.predicate.runDetails.builder.id, builderId);
  assert.deepEqual(result.statement.predicate.buildDefinition.resolvedDependencies, [{
    uri: `git+${sourceUri}@${result.sourceCommit}`,
    digest: { gitCommit: result.sourceCommit },
  }]);
});

test("rejects provenance generation when source is dirty or build timestamps are invalid", async () => {
  const root = await repository();
  await writeFile(join(root, "source.kt"), "uncommitted source");
  await assert.rejects(createSlsaProvenance(options(root)), /dirty or unavailable source tree/);
  await rm(join(root, "source.kt"));
  await assert.rejects(createSlsaProvenance({ ...options(root), finishedOn: "2025-01-01T09:00:00Z" }), /must not precede/);
  await assert.rejects(createSlsaProvenance({ ...options(root), startedOn: "2025-02-30T10:00:00Z" }), /valid UTC RFC 3339/);
  await assert.rejects(createSlsaProvenance({ ...options(root), externalParameters: { task: undefined } }), /JSON-compatible/);
});

test("verifies exact signed subject, builder, source, build type, parameters, and signer trust", async () => {
  const root = await repository();
  const created = await createSlsaProvenance(options(root));
  const bundlePath = await signedBundle(root, created.statement);
  const calls: string[][] = [];
  const result = await verifySlsaProvenance(await verifyInput(root, bundlePath), successfulCosign(calls));
  assert.equal(result.passed, true);
  assert.equal(result.signatureVerified, true);
  assert.equal(result.outcome, "verified");
  assert.equal(result.artifactSha256, created.artifactDigests[0]?.sha256);
  const args = calls[0]!;
  assert.equal(args[0], "verify-blob-attestation");
  assert.equal(args[1], "--bundle");
  assert.notEqual(args[2], bundlePath);
  assert.ok(args[2]?.endsWith("/attestation.bundle"));
  assert.deepEqual(args.slice(3, 7), ["--type", "slsaprovenance1", "--check-claims=true", "--certificate-identity"]);
  assert.equal(args[7], signer.certificateIdentity);
});

test("does not pass a signed statement with an unexpected builder or build parameters", async () => {
  const root = await repository();
  const created = await createSlsaProvenance(options(root));
  const bundlePath = await signedBundle(root, created.statement);
  const runtime = successfulCosign();
  const wrongBuilder = await verifySlsaProvenance({ ...(await verifyInput(root, bundlePath)), builderId: "https://ci.example.com/builders/other" }, runtime);
  assert.equal(wrongBuilder.outcome, "builder-mismatch");
  assert.equal(wrongBuilder.signatureVerified, true);
  const wrongParameters = await verifySlsaProvenance({ ...(await verifyInput(root, bundlePath)), externalParameters: { task: "assembleRelease" } }, runtime);
  assert.equal(wrongParameters.outcome, "parameters-mismatch");
  const wrongBuildType = await verifySlsaProvenance({ ...(await verifyInput(root, bundlePath)), buildType: "https://ci.example.com/buildtypes/other/v1" }, runtime);
  assert.equal(wrongBuildType.outcome, "build-type-mismatch");
  const wrongSource = await verifySlsaProvenance({ ...(await verifyInput(root, bundlePath)), sourceUri: "https://github.com/example/other" }, runtime);
  assert.equal(wrongSource.outcome, "source-mismatch");
});

test("rejects an invalid Cosign signature and a malformed signed payload", async () => {
  const root = await repository();
  const created = await createSlsaProvenance(options(root));
  const bundlePath = await signedBundle(root, created.statement);
  const invalidSignature = await verifySlsaProvenance(await verifyInput(root, bundlePath), {
    async run() { return { exitCode: 1, outputFile: "/tmp/cosign.log", lineCount: 1, tail: ["signature verification failed"] }; },
  });
  assert.equal(invalidSignature.passed, false);
  assert.equal(invalidSignature.outcome, "signature-invalid");
  assert.equal(invalidSignature.signatureVerified, false);
  await writeFile(bundlePath, "not a bundle");
  const malformed = await verifySlsaProvenance(await verifyInput(root, bundlePath), successfulCosign());
  assert.equal(malformed.passed, false);
  assert.equal(malformed.outcome, "provenance-invalid");
  assert.equal(malformed.signatureVerified, true);
});

test("rejects a signed subject whose digest does not bind the selected artifact", async () => {
  const root = await repository();
  const created = await createSlsaProvenance(options(root));
  const statement = structuredClone(created.statement);
  statement.subject[0]!.digest.sha256 = "0".repeat(64);
  const bundlePath = await signedBundle(root, statement);
  const result = await verifySlsaProvenance(await verifyInput(root, bundlePath), successfulCosign());
  assert.equal(result.passed, false);
  assert.equal(result.outcome, "artifact-mismatch");
});

test("workflow generation writes a new statement and records digest-bound evidence", async () => {
  const root = await repository();
  const metadata = new Map<string, unknown>();
  const actionRuntime = { workflowContext: { metadata } } as unknown as WorkflowActionRuntime;
  const step = createSlsaProvenanceStep();
  const input = { ...options(root), provenancePath: "provenance.json" };
  await step.action!.run(input, {}, actionRuntime);
  const written = JSON.parse(await readFile(join(root, "provenance.json"), "utf8")) as SlsaProvenanceStatement;
  assert.equal(written.predicateType, SLSA_PROVENANCE_TYPE);
  const results = metadata.get(SLSA_PROVENANCE_RESULTS) as { provenanceSha256: string; artifactDigests: { sha256: string }[] }[];
  assert.match(results[0]?.provenanceSha256 ?? "", /^[a-f0-9]{64}$/);
  assert.equal(results[0]?.artifactDigests[0]?.sha256, written.subject[0]?.digest.sha256);
  await assert.rejects(async () => step.action!.run(input, {}, actionRuntime), /already exists/);
});
