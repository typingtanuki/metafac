import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

export const DEFAULT_ANDROID_APK_INSPECTION_TIMEOUT_MS = 60_000;
export const MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS = 300_000;

type ApkFingerprint = { path: string; sha256: string };
export type AndroidApkInspectionOptions = { repositoryPath: string; apkPath: string; timeoutMs?: number };
export type AndroidApkInspectionRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };
export type AndroidApkInspectionResult = {
  apkPath: string;
  artifactSha256: string;
  packageName: string;
  versionCode: string;
  versionName?: string;
  signatureVerified: boolean;
  publisherIdentity: "not-assessed";
  signerCertificateSha256: string[];
  manifestOutputFile?: string;
  manifestLineCount?: number;
  signatureOutputFile?: string;
  signatureLineCount?: number;
};

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

async function fingerprintApk(repositoryPath: string, apkPath: string): Promise<ApkFingerprint> {
  const root = await realpath(resolve(repositoryPath));
  const candidate = resolve(root, apkPath);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(candidate);
  } catch {
    throw new Error(`Android APK is missing or unreadable: ${candidate}`);
  }
  if (!info.isFile()) throw new Error("Android APK path must be a regular file inside the repository");
  let path: string;
  try {
    path = await realpath(candidate);
  } catch {
    throw new Error(`Android APK is missing or unreadable: ${candidate}`);
  }
  if (!isWithin(root, path)) throw new Error("Android APK must resolve inside the repository");
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  try {
    for await (const chunk of stream) hash.update(chunk);
  } catch {
    throw new Error(`Android APK could not be read: ${path}`);
  }
  return { path, sha256: hash.digest("hex") };
}

function commandOutput(result: CommandOutput): string {
  return result.stdout ?? result.tail?.join("\n") ?? "";
}

function assertCommandSucceeded(result: CommandOutput, label: string, timeoutMs: number): void {
  if (result.timedOut) throw new Error(`${label} timed out after ${timeoutMs} ms${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  if (result.launchErrorCode === "ENOENT") throw new Error(`${label} is not installed${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  if (result.launchErrorCode) throw new Error(`${label} could not be launched (${result.launchErrorCode})${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  if (result.exitCode !== 0) throw new Error(`${label} failed (exit ${result.exitCode})${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
}

function parseApkSummary(output: string): { packageName: string; versionCode: string; versionName?: string } {
  const line = output.split(/\r?\n/u).map((value) => value.trim()).find((value) => value.length > 0);
  const match = line && /^(\S+)\s+(\d+)(?:\s+(.*))?$/u.exec(line);
  if (!match) throw new Error("apkanalyzer returned an invalid APK summary");
  return { packageName: match[1]!, versionCode: match[2]!, ...(match[3] ? { versionName: match[3] } : {}) };
}

function signerCertificateDigests(output: string): string[] {
  return [...output.matchAll(/Signer #\d+ certificate SHA-256 digest:\s*([a-f\d:]+)/giu)]
    .map((match) => match[1]!.replaceAll(":", "").toLowerCase())
    .filter((digest) => /^[a-f0-9]{64}$/u.test(digest));
}

async function runTool(
  runtime: AndroidApkInspectionRuntime,
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<CommandOutput> {
  return (runtime.run ?? runLoggedCommand)({ file, args, cwd, timeoutMs, tailLines: 30, printTail: false });
}

/** Inspects one repository-contained APK and binds all tool results to its SHA-256 digest. */
export async function inspectAndroidApk(
  options: AndroidApkInspectionOptions,
  runtime: AndroidApkInspectionRuntime = {},
): Promise<AndroidApkInspectionResult> {
  if (typeof options.repositoryPath !== "string" || !options.repositoryPath.trim() || options.repositoryPath.includes("\0")) {
    throw new Error("Android APK inspection repository path is required and cannot contain NUL characters");
  }
  if (typeof options.apkPath !== "string" || !options.apkPath.trim() || options.apkPath.includes("\0")) {
    throw new Error("Android APK path is required and cannot contain NUL characters");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_ANDROID_APK_INSPECTION_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS) {
    throw new Error(`Android APK inspection timeout must be between 1000 and ${MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS} milliseconds`);
  }
  const repositoryPath = resolve(options.repositoryPath);
  const before = await fingerprintApk(repositoryPath, options.apkPath);
  const analyzer = async (args: string[], label: string) => {
    const result = await runTool(runtime, "apkanalyzer", args, repositoryPath, timeoutMs);
    assertCommandSucceeded(result, label, timeoutMs);
    return result;
  };

  const summary = await analyzer(["apk", "summary", before.path], "apkanalyzer APK summary");
  const parsed = parseApkSummary(commandOutput(summary));
  const manifest = await analyzer(["manifest", "print", before.path], "apkanalyzer manifest inspection");
  const signature = await runTool(runtime, "apksigner", ["verify", "--print-certs", before.path], repositoryPath, timeoutMs);
  if (signature.timedOut || signature.launchErrorCode) assertCommandSucceeded(signature, "apksigner verification", timeoutMs);
  const after = await fingerprintApk(repositoryPath, options.apkPath);
  if (after.path !== before.path || after.sha256 !== before.sha256) {
    throw new Error("Android APK changed during inspection; metadata and signature evidence were discarded");
  }

  return {
    apkPath: before.path,
    artifactSha256: before.sha256,
    ...parsed,
    signatureVerified: signature.exitCode === 0,
    publisherIdentity: "not-assessed",
    signerCertificateSha256: signerCertificateDigests(commandOutput(signature)),
    ...(manifest.outputFile ? { manifestOutputFile: manifest.outputFile, manifestLineCount: manifest.lineCount ?? 0 } : {}),
    ...(signature.outputFile ? { signatureOutputFile: signature.outputFile, signatureLineCount: signature.lineCount ?? 0 } : {}),
  };
}
