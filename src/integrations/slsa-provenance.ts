import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { checkGitRepository } from "./git-repository.js";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

const execFileAsync = promisify(execFile);
export const SLSA_PROVENANCE_TYPE = "https://slsa.dev/provenance/v1";
export const IN_TOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const DEFAULT_SLSA_PROVENANCE_TIMEOUT_MS = 300_000;
const MAX_SLSA_PROVENANCE_TIMEOUT_MS = 300_000;
const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const COMMIT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

export type SlsaProvenanceStatement = {
  _type: typeof IN_TOTO_STATEMENT_TYPE;
  subject: { name: string; digest: { sha256: string } }[];
  predicateType: typeof SLSA_PROVENANCE_TYPE;
  predicate: {
    buildDefinition: {
      buildType: string;
      externalParameters: Record<string, unknown>;
      resolvedDependencies: { uri: string; digest: { gitCommit: string } }[];
    };
    runDetails: {
      builder: { id: string };
      metadata: { invocationId: string; startedOn: string; finishedOn: string };
    };
  };
};

export type CreateSlsaProvenanceOptions = {
  repositoryPath: string;
  artifactPaths: readonly string[];
  sourceUri: string;
  builderId: string;
  buildType: string;
  externalParameters: Record<string, unknown>;
  invocationId: string;
  startedOn: string;
  finishedOn: string;
};

export type CreateSlsaProvenanceResult = {
  statement: SlsaProvenanceStatement;
  sourceCommit: string;
  sourceFingerprint: string;
  artifactDigests: { path: string; sha256: string }[];
};

export type SlsaSignatureTrust =
  | { kind: "public-key"; publicKeyPath: string; trustedRootPath?: string }
  | { kind: "keyless"; certificateIdentity: string; oidcIssuer: string; trustedRootPath?: string };

export type VerifySlsaProvenanceOptions = {
  repositoryPath: string;
  artifactPath: string;
  bundlePath: string;
  sourceUri: string;
  builderId: string;
  buildType: string;
  externalParameters: Record<string, unknown>;
  signatureTrust: SlsaSignatureTrust;
  timeoutMs?: number;
};

export type VerifySlsaProvenanceResult = {
  passed: boolean;
  outcome: "verified" | "signature-invalid" | "provenance-invalid" | "artifact-mismatch" | "builder-mismatch" | "source-mismatch" | "build-type-mismatch" | "parameters-mismatch" | "source-changed";
  signatureVerified: boolean;
  artifactPath: string;
  artifactSha256: string;
  summary: string;
  diagnostics: string[];
  outputFile?: string;
  lineCount?: number;
};

export type SlsaProvenanceRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };

function validateText(value: string, label: string): void {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`${label} is required and cannot contain NUL characters`);
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_SLSA_PROVENANCE_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_SLSA_PROVENANCE_TIMEOUT_MS) {
    throw new Error(`Provenance verification timeout must be between 1000 and ${MAX_SLSA_PROVENANCE_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function canonicalUri(value: string, label: string, protocols: readonly string[]): string {
  validateText(value, label);
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an absolute URI`); }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} must use an allowed scheme and contain no credentials, query, or fragment`);
  }
  return url.toString().replace(/\/$/, "");
}

function canonicalSourceUri(value: string): string {
  return canonicalUri(value, "Source URI", ["https:", "ssh:"]);
}

function canonicalHttpsUri(value: string, label: string): string {
  return canonicalUri(value, label, ["https:"]);
}

function normalizeJsonObject(value: Record<string, unknown>, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} must be a plain JSON object`);
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value, (_key, item) => {
      if (item === undefined || typeof item === "function" || typeof item === "symbol" || typeof item === "bigint" ||
          (typeof item === "number" && !Number.isFinite(item))) {
        throw new Error("Not JSON-compatible");
      }
      return item;
    });
  } catch { throw new Error(`${label} must contain only JSON-compatible values`); }
  if (!serialized || Buffer.byteLength(serialized) > 256 * 1024) throw new Error(`${label} must serialize to at most 256 KiB`);
  let parsed: unknown;
  try { parsed = JSON.parse(serialized); } catch { throw new Error(`${label} must contain only JSON-compatible values`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${label} must be a JSON object`);
  return parsed as Record<string, unknown>;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function containedFile(root: string, selectedPath: string, label: string): Promise<{ path: string; relativePath: string }> {
  validateText(selectedPath, `${label} path`);
  if (isAbsolute(selectedPath) || selectedPath.includes("\\") || selectedPath.split("/").includes("..")) {
    throw new Error(`${label} path must be repository-relative and cannot escape the repository`);
  }
  const candidate = resolve(root, selectedPath);
  if (!within(root, candidate)) throw new Error(`${label} path must remain inside the repository`);
  let details: Awaited<ReturnType<typeof lstat>>;
  try { details = await lstat(candidate); } catch { throw new Error(`${label} is missing or unreadable: ${selectedPath}`); }
  if (!details.isFile()) throw new Error(`${label} must be a regular file inside the repository`);
  const path = await realpath(candidate);
  if (!within(root, path)) throw new Error(`${label} must resolve inside the repository`);
  return { path, relativePath: relative(root, path).split(sep).join("/") };
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function stableSha256(path: string): Promise<string> {
  const before = await lstat(path, { bigint: true });
  const digest = await sha256(path);
  const after = await lstat(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw new Error("File changed while calculating its SHA-256 digest");
  }
  return digest;
}

async function sourceCommit(repositoryPath: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "rev-parse", "--verify", "HEAD^{commit}"], {
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  const commit = stdout.trim().toLowerCase();
  if (!COMMIT_ID.test(commit)) throw new Error("Git returned an invalid source commit identifier");
  return commit;
}

function validateTimes(startedOn: string, finishedOn: string): void {
  const timestampPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
  const started = Date.parse(startedOn);
  const finished = Date.parse(finishedOn);
  if (!timestampPattern.test(startedOn) || !timestampPattern.test(finishedOn) ||
      !Number.isFinite(started) || !Number.isFinite(finished) ||
      new Date(started).toISOString().slice(0, 19) !== startedOn.slice(0, 19) ||
      new Date(finished).toISOString().slice(0, 19) !== finishedOn.slice(0, 19)) {
    throw new Error("Build timestamps must be valid UTC RFC 3339 timestamps");
  }
  const startBase = startedOn.slice(0, 19);
  const finishBase = finishedOn.slice(0, 19);
  const startFraction = startedOn.match(/\.(\d+)Z$/)?.[1] ?? "";
  const finishFraction = finishedOn.match(/\.(\d+)Z$/)?.[1] ?? "";
  const precision = Math.max(startFraction.length, finishFraction.length);
  const startValue = `${startBase}.${startFraction.padEnd(Math.max(1, precision), "0")}`;
  const finishValue = `${finishBase}.${finishFraction.padEnd(Math.max(1, precision), "0")}`;
  if (finishValue < startValue) throw new Error("Build finish time must not precede its start time");
}

/** Creates an unsigned SLSA v1 statement from a clean, committed source tree and explicit build evidence. */
export async function createSlsaProvenance(options: CreateSlsaProvenanceOptions): Promise<CreateSlsaProvenanceResult> {
  validateText(options.repositoryPath, "Repository path");
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const sourceUri = canonicalSourceUri(options.sourceUri);
  const builderId = canonicalHttpsUri(options.builderId, "Builder ID");
  const buildType = canonicalHttpsUri(options.buildType, "Build type");
  const invocationId = options.invocationId?.trim();
  validateText(invocationId, "Invocation ID");
  validateTimes(options.startedOn, options.finishedOn);
  const externalParameters = normalizeJsonObject(options.externalParameters, "External parameters");
  if (!Array.isArray(options.artifactPaths) || options.artifactPaths.length === 0) throw new Error("At least one artifact path is required");
  if (new Set(options.artifactPaths).size !== options.artifactPaths.length) throw new Error("Artifact paths must be unique");
  const clean = await checkGitRepository(repositoryPath, true);
  if (clean !== true) throw new Error(`Cannot create provenance from a dirty or unavailable source tree: ${clean}`);
  const initialFingerprint = await workingTreeFingerprint(repositoryPath);
  const commit = await sourceCommit(repositoryPath);
  const artifactDigests: { path: string; sha256: string }[] = [];
  for (const selectedPath of options.artifactPaths) {
    const file = await containedFile(repositoryPath, selectedPath, "Artifact");
    artifactDigests.push({ path: file.relativePath, sha256: await stableSha256(file.path) });
  }
  const finalFingerprint = await workingTreeFingerprint(repositoryPath);
  if (initialFingerprint !== finalFingerprint || await sourceCommit(repositoryPath) !== commit) {
    throw new Error("Source or artifact inputs changed while generating provenance; evidence was discarded");
  }
  const statement: SlsaProvenanceStatement = {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: artifactDigests.map(({ path, sha256: digest }) => ({ name: path, digest: { sha256: digest } })),
    predicateType: SLSA_PROVENANCE_TYPE,
    predicate: {
      buildDefinition: {
        buildType,
        externalParameters,
        resolvedDependencies: [{ uri: `git+${sourceUri}@${commit}`, digest: { gitCommit: commit } }],
      },
      runDetails: {
        builder: { id: builderId },
        metadata: { invocationId, startedOn: options.startedOn, finishedOn: options.finishedOn },
      },
    },
  };
  return { statement, sourceCommit: commit, sourceFingerprint: finalFingerprint, artifactDigests };
}

function decodeBundlePayload(value: unknown): unknown {
  if (!value || typeof value !== "object") throw new Error("Cosign bundle must be a JSON object");
  const envelope = (value as Record<string, unknown>).dsseEnvelope;
  if (!envelope || typeof envelope !== "object") throw new Error("Cosign bundle has no DSSE envelope");
  const record = envelope as Record<string, unknown>;
  if (record.payloadType !== "application/vnd.in-toto+json" || typeof record.payload !== "string" || !record.payload) {
    throw new Error("Cosign bundle does not contain an in-toto statement payload");
  }
  let payload: Buffer;
  try { payload = Buffer.from(record.payload, "base64"); } catch { throw new Error("Cosign bundle statement payload is not valid base64"); }
  if (!payload.length || payload.length > MAX_BUNDLE_BYTES) throw new Error("Cosign bundle statement payload is empty or too large");
  let statement: unknown;
  try { statement = JSON.parse(payload.toString("utf8")); } catch { throw new Error("Cosign bundle statement payload is not valid JSON"); }
  return statement;
}

function isStatement(value: unknown): value is SlsaProvenanceStatement {
  if (!value || typeof value !== "object") return false;
  const statement = value as Record<string, unknown>;
  const predicate = statement.predicate as Record<string, unknown> | undefined;
  const definition = predicate?.buildDefinition as Record<string, unknown> | undefined;
  const runDetails = predicate?.runDetails as Record<string, unknown> | undefined;
  return statement._type === IN_TOTO_STATEMENT_TYPE && statement.predicateType === SLSA_PROVENANCE_TYPE &&
    Array.isArray(statement.subject) && !!definition && Array.isArray(definition.resolvedDependencies) &&
    !!runDetails && !!runDetails.builder && typeof runDetails.builder === "object" &&
    !!runDetails.metadata && typeof runDetails.metadata === "object";
}

function cosignArguments(options: VerifySlsaProvenanceOptions, bundlePath: string, artifactPath: string): string[] {
  const args = ["verify-blob-attestation", "--bundle", bundlePath, "--type", "slsaprovenance1", "--check-claims=true"];
  if (options.signatureTrust.kind === "public-key") {
    args.push("--key", resolve(options.repositoryPath, options.signatureTrust.publicKeyPath));
  } else {
    args.push("--certificate-identity", options.signatureTrust.certificateIdentity, "--certificate-oidc-issuer", options.signatureTrust.oidcIssuer);
  }
  if (options.signatureTrust.trustedRootPath) args.push("--trusted-root", resolve(options.repositoryPath, options.signatureTrust.trustedRootPath));
  args.push(artifactPath);
  return args;
}

function failure(
  outcome: VerifySlsaProvenanceResult["outcome"],
  artifactPath: string,
  artifactSha256: string,
  signatureVerified: boolean,
  summary: string,
  diagnostics: string[] = [],
  command?: CommandOutput,
): VerifySlsaProvenanceResult {
  return {
    passed: false,
    outcome,
    signatureVerified,
    artifactPath,
    artifactSha256,
    summary,
    diagnostics: diagnostics.slice(-20).map((line) => line.length > 500 ? `${line.slice(0, 497)}...` : line),
    ...(command?.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {}),
  };
}

/** Verifies a Sigstore-signed SLSA v1 blob attestation and its exact expected source/build claims. */
export async function verifySlsaProvenance(
  options: VerifySlsaProvenanceOptions,
  runtime: SlsaProvenanceRuntime = {},
): Promise<VerifySlsaProvenanceResult> {
  validateText(options.repositoryPath, "Repository path");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const artifact = await containedFile(repositoryPath, options.artifactPath, "Artifact");
  const bundle = await containedFile(repositoryPath, options.bundlePath, "Provenance bundle");
  const sourceUri = canonicalSourceUri(options.sourceUri);
  const builderId = canonicalHttpsUri(options.builderId, "Expected builder ID");
  const buildType = canonicalHttpsUri(options.buildType, "Expected build type");
  const expectedParameters = normalizeJsonObject(options.externalParameters, "Expected external parameters");
  if (options.signatureTrust.kind === "public-key") {
    validateText(options.signatureTrust.publicKeyPath, "Public key path");
    if (options.signatureTrust.trustedRootPath) validateText(options.signatureTrust.trustedRootPath, "Trusted root path");
  } else if (options.signatureTrust.kind === "keyless") {
    validateText(options.signatureTrust.certificateIdentity, "Certificate identity");
    validateText(options.signatureTrust.oidcIssuer, "OIDC issuer");
    if (options.signatureTrust.trustedRootPath) validateText(options.signatureTrust.trustedRootPath, "Trusted root path");
  } else {
    throw new Error("Signature trust must use a pinned public key or exact keyless certificate identity and issuer");
  }
  const clean = await checkGitRepository(repositoryPath, true);
  if (clean !== true) throw new Error(`Cannot verify provenance against a dirty or unavailable source tree: ${clean}`);
  const initialFingerprint = await workingTreeFingerprint(repositoryPath);
  const expectedCommit = await sourceCommit(repositoryPath);
  const artifactDigest = await stableSha256(artifact.path);
  let bundleBytes: Buffer;
  try {
    const details = await lstat(bundle.path);
    if (details.size > MAX_BUNDLE_BYTES) throw new Error("Cosign bundle exceeds the 16 MiB limit");
    bundleBytes = await readFile(bundle.path);
    if (bundleBytes.length > MAX_BUNDLE_BYTES) throw new Error("Cosign bundle exceeds the 16 MiB limit");
  } catch (error) {
    return failure("provenance-invalid", artifact.relativePath, artifactDigest, false,
      error instanceof Error ? error.message : "Cosign bundle is invalid");
  }
  const bundleDigest = createHash("sha256").update(bundleBytes).digest("hex");
  const verifierDirectory = await mkdtemp(join(tmpdir(), "metafac-slsa-"));
  const verifierBundle = join(verifierDirectory, "attestation.bundle");
  let command: CommandOutput;
  let verifiedBundleDigest: string;
  try {
    await writeFile(verifierBundle, bundleBytes, { flag: "wx", mode: 0o600 });
    command = await (runtime.run ?? runLoggedCommand)({
      file: "cosign",
      args: cosignArguments(options, verifierBundle, artifact.path),
      cwd: repositoryPath,
      timeoutMs,
      tailLines: 20,
      printTail: false,
    });
    verifiedBundleDigest = await sha256(verifierBundle);
  } catch (error) {
    return failure("signature-invalid", artifact.relativePath, artifactDigest, false,
      `Cosign verification could not run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(verifierDirectory, { recursive: true, force: true });
  }
  const afterCommandArtifactDigest = await stableSha256(artifact.path);
  const finalFingerprint = await workingTreeFingerprint(repositoryPath);
  if (artifactDigest !== afterCommandArtifactDigest || bundleDigest !== verifiedBundleDigest || initialFingerprint !== finalFingerprint || await sourceCommit(repositoryPath) !== expectedCommit) {
    return failure("source-changed", artifact.relativePath, artifactDigest, false, "Source, artifact, or signed bundle changed during provenance verification; evidence was discarded", command.tail, command);
  }
  if (command.timedOut || command.launchErrorCode || command.exitCode !== 0) {
    return failure("signature-invalid", artifact.relativePath, artifactDigest, false,
      `Cosign signature verification failed${command.timedOut ? ` (timed out after ${timeoutMs} ms)` : command.launchErrorCode ? ` (launch error ${command.launchErrorCode})` : ` (exit ${command.exitCode})`}`,
      command.tail, command);
  }
  let statement: unknown;
  try {
    statement = decodeBundlePayload(JSON.parse(bundleBytes.toString("utf8")));
  } catch (error) {
    return failure("provenance-invalid", artifact.relativePath, artifactDigest, true,
      error instanceof Error ? error.message : "Cosign bundle is invalid", command.tail, command);
  }
  if (!isStatement(statement)) return failure("provenance-invalid", artifact.relativePath, artifactDigest, true, "Signed payload is not an SLSA v1 in-toto statement", command.tail, command);
  const subject = statement.subject.find((entry) => entry && entry.name === artifact.relativePath);
  if (!subject || !subject.digest || subject.digest.sha256 !== artifactDigest) {
    return failure("artifact-mismatch", artifact.relativePath, artifactDigest, true, "Signed provenance subject does not bind the selected artifact digest and path", command.tail, command);
  }
  if (statement.predicate.runDetails.builder.id !== builderId) return failure("builder-mismatch", artifact.relativePath, artifactDigest, true, "Signed provenance builder ID does not match the expected builder", command.tail, command);
  if (statement.predicate.buildDefinition.buildType !== buildType) return failure("build-type-mismatch", artifact.relativePath, artifactDigest, true, "Signed provenance build type does not match the expected build type", command.tail, command);
  if (canonicalJson(statement.predicate.buildDefinition.externalParameters) !== canonicalJson(expectedParameters)) {
    return failure("parameters-mismatch", artifact.relativePath, artifactDigest, true, "Signed provenance external parameters do not match the expected build parameters", command.tail, command);
  }
  const expectedSource = `git+${sourceUri}@${expectedCommit}`;
  const sourceMatches = statement.predicate.buildDefinition.resolvedDependencies.some((dependency) =>
    dependency && dependency.uri === expectedSource && dependency.digest?.gitCommit === expectedCommit);
  if (!sourceMatches) return failure("source-mismatch", artifact.relativePath, artifactDigest, true, "Signed provenance source repository or commit does not match the current clean checkout", command.tail, command);
  return {
    passed: true,
    outcome: "verified",
    signatureVerified: true,
    artifactPath: artifact.relativePath,
    artifactSha256: artifactDigest,
    summary: "Cosign signature, trusted signer, artifact subject, SLSA builder, source, build type, and external parameters verified",
    diagnostics: (command.tail ?? []).slice(-20),
    ...(command.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {}),
  };
}
