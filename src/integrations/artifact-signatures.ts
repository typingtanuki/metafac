import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

export const DEFAULT_ARTIFACT_SIGNATURE_TIMEOUT_MS = 300_000;
export const MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS = 300_000;
const AUTHORIZATION_TIMEOUT_MS = 30_000;

export type ArtifactSignatureTrust =
  | { kind: "public-key"; publicKeyPath: string }
  | { kind: "keyless"; certificateIdentity: string; oidcIssuer: string };

export type BlobSigningOptions = {
  kind: "blob";
  repositoryPath: string;
  artifactPath: string;
  bundlePath: string;
  timeoutMs?: number;
};
export type ContainerSigningOptions = {
  kind: "container";
  repositoryPath: string;
  imageReference: string;
  timeoutMs?: number;
};
export type SignArtifactOptions = BlobSigningOptions | ContainerSigningOptions;

export type BlobSignatureVerificationOptions = {
  kind: "blob";
  repositoryPath: string;
  artifactPath: string;
  bundlePath: string;
  trust: ArtifactSignatureTrust;
  timeoutMs?: number;
};
export type ContainerSignatureVerificationOptions = {
  kind: "container";
  repositoryPath: string;
  imageReference: string;
  trust: ArtifactSignatureTrust;
  timeoutMs?: number;
};
export type VerifyArtifactSignatureOptions = BlobSignatureVerificationOptions | ContainerSignatureVerificationOptions;

export type ArtifactSigningAuthorizationRequest =
  | { operation: "sign-blob"; artifact: { kind: "blob"; path: string; sha256: string }; bundlePath: string }
  | { operation: "sign-container"; artifact: { kind: "container"; imageReference: string; digest: string } };

export type ArtifactSigningAuthorizer = (request: ArtifactSigningAuthorizationRequest) => Promise<"allow" | "deny">;
export type ArtifactSignatureRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };

export type ArtifactSigningResult = {
  kind: "blob" | "container";
  artifact: string;
  artifactSha256: string;
  bundlePath?: string;
  bundleSha256?: string;
  summary: string;
  outputFile?: string;
  lineCount?: number;
};
export type ArtifactSignatureVerificationResult = {
  kind: "blob" | "container";
  artifact: string;
  artifactSha256: string;
  signatureVerified: boolean;
  summary: string;
  diagnostics: string[];
  outputFile?: string;
  lineCount?: number;
};

function validateText(value: string, label: string): void {
  if (typeof value !== "string" || !value.trim() || /[\0\r\n]/u.test(value)) {
    throw new Error(`${label} is required and cannot contain NUL characters or line breaks`);
  }
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_ARTIFACT_SIGNATURE_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS) {
    throw new Error(`Artifact signature timeout must be between 1000 and ${MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function stableHash(path: string): Promise<string> {
  const before = await hashFile(path);
  const after = await hashFile(path);
  if (before !== after) throw new Error("Artifact changed while its digest was being calculated");
  return before;
}

async function repositoryRoot(repositoryPath: string): Promise<string> {
  validateText(repositoryPath, "Repository path");
  return realpath(resolve(repositoryPath));
}

async function containedFile(root: string, selectedPath: string, label: string): Promise<string> {
  validateText(selectedPath, label);
  const candidate = resolve(root, selectedPath);
  let info: Awaited<ReturnType<typeof lstat>>;
  try { info = await lstat(candidate); } catch { throw new Error(`${label} is missing or unreadable`); }
  if (!info.isFile()) throw new Error(`${label} must be a regular file`);
  const canonical = await realpath(candidate);
  if (!isWithin(root, canonical)) throw new Error(`${label} must resolve inside the repository`);
  return canonical;
}

async function newContainedFile(root: string, selectedPath: string, label: string): Promise<string> {
  validateText(selectedPath, label);
  if (isAbsolute(selectedPath)) throw new Error(`${label} must be repository-relative`);
  const candidate = resolve(root, selectedPath);
  if (!isWithin(root, candidate) || relative(root, candidate).split(sep)[0] === ".git") {
    throw new Error(`${label} must be a repository-relative path outside .git`);
  }
  const parent = await realpath(dirname(candidate)).catch(() => undefined);
  if (!parent || !isWithin(root, parent)) throw new Error(`${label} parent must exist inside the repository`);
  const target = join(parent, candidate.slice(dirname(candidate).length + 1));
  if (await lstat(target).then(() => true, () => false)) throw new Error(`${label} already exists`);
  return target;
}

function imageDigest(imageReference: string): string {
  validateText(imageReference, "Container image reference");
  const digest = /@sha256:([a-f0-9]{64})$/u.exec(imageReference)?.[1];
  if (!digest) throw new Error("Container image reference must be pinned to a lowercase SHA-256 digest");
  return digest;
}

function validateTrust(trust: ArtifactSignatureTrust): void {
  if (!trust || typeof trust !== "object") throw new Error("Signature trust policy is required");
  if (trust.kind === "public-key") validateText(trust.publicKeyPath, "Public key path");
  else if (trust.kind === "keyless") {
    validateText(trust.certificateIdentity, "Expected keyless certificate identity");
    validateText(trust.oidcIssuer, "Expected keyless OIDC issuer");
  } else throw new Error("Signature trust must pin a public key or exact keyless certificate identity and issuer");
}


function commandEvidence(command: CommandOutput): Pick<ArtifactSignatureVerificationResult, "outputFile" | "lineCount"> {
  return command.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {};
}

async function authorize(request: ArtifactSigningAuthorizationRequest, callback: ArtifactSigningAuthorizer): Promise<void> {
  if (typeof callback !== "function") throw new Error("A host-owned artifact-signing authorizer is required");
  let timer: NodeJS.Timeout | undefined;
  try {
    const frozenRequest: ArtifactSigningAuthorizationRequest = request.operation === "sign-blob"
      ? Object.freeze({ operation: request.operation, artifact: Object.freeze({ ...request.artifact }), bundlePath: request.bundlePath })
      : Object.freeze({ operation: request.operation, artifact: Object.freeze({ ...request.artifact }) });
    const decision = await Promise.race([
      Promise.resolve().then(() => callback(frozenRequest)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Artifact-signing authorization timed out")), AUTHORIZATION_TIMEOUT_MS);
      }),
    ]);
    if (decision !== "allow") throw new Error("Artifact signing was not authorized");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function run(runtime: ArtifactSignatureRuntime, args: string[], root: string, timeoutMs: number): Promise<CommandOutput> {
  return (runtime.run ?? runLoggedCommand)({ file: "cosign", args, cwd: root, timeoutMs, tailLines: 30, printTail: false });
}

function signingFailure(command: CommandOutput, timeoutMs: number): Error {
  if (command.launchErrorCode) {
    return new Error(`Cosign signing could not launch (${command.launchErrorCode}); no signature write was attempted`);
  }
  const reason = command.timedOut ? `timed out after ${timeoutMs} ms` : `exited with code ${command.exitCode}`;
  return new Error(`Cosign signing ${reason}; remote signature state may be unknown`);
}

/** Signs package/blob files or digest-pinned container images with the host's ambient keyless identity. */
export async function signArtifact(
  options: SignArtifactOptions,
  authorizeSigning: ArtifactSigningAuthorizer,
  runtime: ArtifactSignatureRuntime = {},
): Promise<ArtifactSigningResult> {
  const timeoutMs = validateTimeout(options.timeoutMs);
  const root = await repositoryRoot(options.repositoryPath);
  if (options.kind === "container") {
    const digest = imageDigest(options.imageReference);
    const request: ArtifactSigningAuthorizationRequest = {
      operation: "sign-container",
      artifact: { kind: "container", imageReference: options.imageReference, digest },
    };
    await authorize(request, authorizeSigning);
    const command = await run(runtime, ["sign", "--yes", options.imageReference], root, timeoutMs);
    if (command.timedOut || command.launchErrorCode || command.exitCode !== 0) throw signingFailure(command, timeoutMs);
    return {
      kind: "container", artifact: options.imageReference, artifactSha256: digest,
      summary: "Container image signature created for the pinned digest", ...commandEvidence(command),
    };
  }

  validateText(options.artifactPath, "Artifact path");
  const artifactPath = await containedFile(root, options.artifactPath, "Artifact");
  const bundlePath = await newContainedFile(root, options.bundlePath, "Signature bundle output path");
  if (bundlePath === artifactPath) throw new Error("Artifact and signature bundle paths must be distinct");
  const artifactSha256 = await stableHash(artifactPath);
  const relativeArtifact = relative(root, artifactPath);
  const request: ArtifactSigningAuthorizationRequest = {
    operation: "sign-blob",
    artifact: { kind: "blob", path: relativeArtifact, sha256: artifactSha256 },
    bundlePath: relative(root, bundlePath),
  };
  await authorize(request, authorizeSigning);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "metafac-cosign-"));
  const temporaryBundle = join(temporaryDirectory, "artifact.bundle");
  let copiedBundle = false;
  try {
    const command = await run(runtime, ["sign-blob", "--yes", "--bundle", temporaryBundle, artifactPath], root, timeoutMs);
    if (command.timedOut || command.launchErrorCode || command.exitCode !== 0) throw signingFailure(command, timeoutMs);
    if (!(await lstat(temporaryBundle).catch(() => undefined))?.isFile()) {
      throw new Error("Cosign succeeded without creating a signature bundle");
    }
    await copyFile(temporaryBundle, bundlePath, constants.COPYFILE_EXCL);
    copiedBundle = true;
    if (await stableHash(artifactPath) !== artifactSha256) throw new Error("Artifact changed during signing; generated signature evidence was discarded");
    return {
      kind: "blob", artifact: relativeArtifact, artifactSha256,
      bundlePath: relative(root, bundlePath),
      bundleSha256: await stableHash(bundlePath),
      summary: "Blob signature bundle created for the selected artifact digest", ...commandEvidence(command),
    };
  } catch (error) {
    if (copiedBundle) await rm(bundlePath, { force: true });
    throw error;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

/** Verifies blob, package, and container signatures against pinned key material or exact keyless identity and issuer. */
export async function verifyArtifactSignature(
  options: VerifyArtifactSignatureOptions,
  runtime: ArtifactSignatureRuntime = {},
): Promise<ArtifactSignatureVerificationResult> {
  const timeoutMs = validateTimeout(options.timeoutMs);
  validateTrust(options.trust);
  const root = await repositoryRoot(options.repositoryPath);
  let artifact: string;
  let artifactSha256: string;
  let selectedArtifact: string;
  let bundlePath: string | undefined;
  if (options.kind === "container") {
    artifactSha256 = imageDigest(options.imageReference);
    artifact = options.imageReference;
    selectedArtifact = options.imageReference;
  } else {
    artifact = await containedFile(root, options.artifactPath, "Artifact");
    bundlePath = await containedFile(root, options.bundlePath, "Signature bundle");
    artifactSha256 = await stableHash(artifact);
    selectedArtifact = relative(root, artifact);
  }
  const bundleSha256 = bundlePath ? await stableHash(bundlePath) : undefined;
  let args: string[];
  if (options.kind === "blob") {
    if (!bundlePath) throw new Error("Blob signature bundle is required");
    args = ["verify-blob", "--bundle", bundlePath];
  } else {
    args = ["verify"];
  }
  if (options.trust.kind === "public-key") args.push("--key", await containedFile(root, options.trust.publicKeyPath, "Public key"));
  else args.push("--certificate-identity", options.trust.certificateIdentity, "--certificate-oidc-issuer", options.trust.oidcIssuer);
  args.push(artifact);
  const command = await run(runtime, args, root, timeoutMs);
  if (bundlePath && (await stableHash(bundlePath) !== bundleSha256 || await stableHash(artifact) !== artifactSha256)) {
    throw new Error("Artifact or signature bundle changed during verification; signature evidence was discarded");
  }
  const signatureVerified = !command.timedOut && !command.launchErrorCode && command.exitCode === 0;
  const reason = command.timedOut ? `timed out after ${timeoutMs} ms` : command.launchErrorCode ? `could not launch (${command.launchErrorCode})` : `exited with code ${command.exitCode}`;
  return {
    kind: options.kind,
    artifact: selectedArtifact,
    artifactSha256,
    signatureVerified,
    summary: signatureVerified ? "Cosign signature and pinned signer identity verified" : `Cosign signature verification failed (${reason})`,
    diagnostics: (command.tail ?? []).slice(-30).map((line) => line.length > 500 ? `${line.slice(0, 497)}...` : line),
    ...commandEvidence(command),
  };
}
