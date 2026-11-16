import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

export const DEFAULT_JAVA_ARTIFACT_TIMEOUT_MS = 300_000;
export const MAX_JAVA_ARTIFACT_TIMEOUT_MS = 300_000;
export type JavaArtifactsRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };
export type VerifyJarSignatureOptions = { repositoryPath: string; jarPath: string; timeoutMs?: number };
export type JarSignatureResult = {
  jarPath: string;
  artifactSha256: string;
  signatureVerified: boolean;
  publisherIdentity: "not-assessed";
  summary: string;
  diagnostics: string[];
  outputFile?: string;
  lineCount?: number;
};
export type JpackageFormat = "exe" | "msi" | "dmg" | "pkg" | "deb" | "rpm";
export type CreateJpackageInstallerOptions = {
  repositoryPath: string;
  inputDirectory: string;
  mainJar: string;
  appName: string;
  appVersion: string;
  mainClass: string;
  destinationDirectory: string;
  format: JpackageFormat;
  timeoutMs?: number;
};
export type JpackageInstallerResult = {
  format: JpackageFormat;
  installerPath?: string;
  artifactSha256?: string;
  passed: boolean;
  summary: string;
  diagnostics?: string[];
  partialOutputDirectory?: string;
  outputFile?: string;
  lineCount?: number;
};

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function validateTimeout(timeoutMs: number | undefined, label: string): number {
  const timeout = timeoutMs ?? DEFAULT_JAVA_ARTIFACT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_JAVA_ARTIFACT_TIMEOUT_MS) {
    throw new Error(`${label} timeout must be between 1000 and ${MAX_JAVA_ARTIFACT_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function validateText(value: string, label: string): void {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`${label} is required and cannot contain NUL characters`);
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function containedRegularFile(root: string, selectedPath: string, label: string): Promise<string> {
  const path = resolve(root, selectedPath);
  let stat: Awaited<ReturnType<typeof lstat>>;
  try { stat = await lstat(path); } catch { throw new Error(`${label} is missing or unreadable: ${path}`); }
  if (!stat.isFile()) throw new Error(`${label} must be a regular file inside the repository`);
  const canonical = await realpath(path);
  if (!isWithin(root, canonical)) throw new Error(`${label} must resolve inside the repository`);
  return canonical;
}

async function run(runtime: JavaArtifactsRuntime, file: string, args: string[], cwd: string, timeoutMs: number): Promise<CommandOutput> {
  return (runtime.run ?? runLoggedCommand)({ file, args, cwd, timeoutMs, tailLines: 30, printTail: false });
}

function commandText(result: CommandOutput): string {
  return [result.stdout, result.stderr, ...(result.tail ?? [])].filter(Boolean).join("\n");
}

function verifiedJarOutput(text: string): boolean {
  if (/^\s*jar\s+is\s+unsigned\s*\.?\s*$/im.test(text) || /^\s*jar\s+is\s+not\s+signed\s*\.?\s*$/im.test(text)) return false;
  return /^\s*jar\s+verified\s*\.?\s*$/im.test(text);
}

function boundedDiagnostic(value: string): string {
  return value.length > 500 ? `${value.slice(0, 497)}...` : value;
}

function boundedDiagnostics(lines: readonly string[] | undefined): string[] {
  return (lines ?? []).slice(-30).map(boundedDiagnostic);
}

/** Verifies JAR signature integrity only; it does not assess publisher identity or trust. */
export async function verifyJarSignature(options: VerifyJarSignatureOptions, runtime: JavaArtifactsRuntime = {}): Promise<JarSignatureResult> {
  validateText(options.repositoryPath, "Repository path");
  validateText(options.jarPath, "JAR path");
  const timeoutMs = validateTimeout(options.timeoutMs, "JAR signature verification");
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const jarPath = await containedRegularFile(repositoryPath, options.jarPath, "JAR");
  if (!jarPath.toLowerCase().endsWith(".jar")) throw new Error("JAR path must have a .jar extension");
  const before = await hashFile(jarPath);
  const result = await run(runtime, "jarsigner", ["-verify", "-verbose", "-certs", jarPath], repositoryPath, timeoutMs);
  const after = await hashFile(jarPath);
  if (before !== after) throw new Error("JAR changed during signature verification; signature evidence was discarded");
  const verified = !result.timedOut && !result.launchErrorCode && result.exitCode === 0 && verifiedJarOutput(commandText(result));
  return {
    jarPath,
    artifactSha256: before,
    signatureVerified: verified,
    publisherIdentity: "not-assessed",
    summary: verified ? "JAR signature verified; publisher identity and trust not assessed" : `JAR signature verification failed${result.timedOut ? ` (timed out after ${timeoutMs} ms)` : result.launchErrorCode ? ` (launch error ${result.launchErrorCode})` : ` (exit ${result.exitCode})`}`,
    diagnostics: boundedDiagnostics(result.tail),
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}

const platformInstallerTypes: Record<string, Partial<Record<JpackageFormat, string>>> = {
  win32: { exe: "exe", msi: "msi" },
  darwin: { dmg: "dmg", pkg: "pkg" },
  linux: { deb: "deb", rpm: "rpm" },
};

/** Pure native-platform mapping; exported to keep host gating testable without overrides. */
export function jpackageInstallerTypeForPlatform(format: JpackageFormat, platform: string): string | undefined {
  return platformInstallerTypes[platform]?.[format];
}

async function directoryFingerprint(directory: string): Promise<string> {
  const hash = createHash("sha256");
  async function visit(path: string, relativePath: string): Promise<void> {
    const entries = await readdir(path, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const entryPath = join(path, entry.name);
      const rel = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      hash.update(`${rel}\0`);
      const info = await lstat(entryPath);
      if (info.isSymbolicLink()) throw new Error("Jpackage input directory cannot contain symbolic links");
      if (info.isDirectory()) { hash.update("directory\0"); await visit(entryPath, rel); }
      else if (info.isFile()) { hash.update("file\0"); hash.update(await hashFile(entryPath)); }
      else throw new Error("Jpackage input directory must contain only regular files and directories");
    }
  }
  await visit(directory, "");
  return hash.digest("hex");
}

function safeLeaf(value: string, label: string): void {
  validateText(value, label);
  if (value === "." || value === ".." || /[\\/]/u.test(value)) throw new Error(`${label} must be a single path component`);
}

/** Creates one native installer with fixed arguments and no signing or credential options. */
export async function createJpackageInstaller(options: CreateJpackageInstallerOptions, runtime: JavaArtifactsRuntime = {}): Promise<JpackageInstallerResult> {
  validateText(options.repositoryPath, "Repository path");
  validateText(options.inputDirectory, "Jpackage input directory");
  validateText(options.mainJar, "Main JAR path");
  safeLeaf(options.appName, "Application name");
  safeLeaf(options.appVersion, "Application version");
  validateText(options.mainClass, "Main class");
  validateText(options.destinationDirectory, "Destination directory");
  const type = jpackageInstallerTypeForPlatform(options.format, process.platform);
  if (!type) throw new Error(`Installer format ${options.format} is not supported on native host ${process.platform}`);
  const timeoutMs = validateTimeout(options.timeoutMs, "Jpackage");
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const inputPath = resolve(repositoryPath, options.inputDirectory);
  const inputInfo = await lstat(inputPath).catch(() => undefined);
  if (!inputInfo?.isDirectory()) throw new Error("Jpackage input directory must be a directory inside the repository");
  const canonicalInput = await realpath(inputPath);
  if (!isWithin(repositoryPath, canonicalInput)) throw new Error("Jpackage input directory must resolve inside the repository");
  const mainJar = await containedRegularFile(repositoryPath, join(options.inputDirectory, options.mainJar), "Main JAR");
  if (!isWithin(canonicalInput, mainJar)) throw new Error("Main JAR must be contained in the jpackage input directory");
  const relativeMainJar = relative(canonicalInput, mainJar);
  if (relativeMainJar.split(sep).some((part) => part === "..") || !relativeMainJar.toLowerCase().endsWith(".jar")) throw new Error("Main JAR must be a contained relative JAR path");
  const destination = resolve(repositoryPath, options.destinationDirectory);
  if (!isWithin(repositoryPath, destination) || destination === repositoryPath) throw new Error("Jpackage destination must be a new directory inside the repository");
  const destinationParent = await realpath(resolve(destination, "..")).catch(() => undefined);
  if (!destinationParent || !isWithin(repositoryPath, destinationParent)) throw new Error("Jpackage destination parent must resolve inside the repository");
  const canonicalDestination = resolve(destinationParent, basename(destination));
  if (isWithin(canonicalInput, canonicalDestination)) throw new Error("Jpackage destination must not be inside its input directory");
  const before = await directoryFingerprint(canonicalInput);
  try { await mkdir(canonicalDestination); } catch { throw new Error(`Jpackage destination already exists or cannot be created: ${canonicalDestination}`); }
  const args = ["--type", type, "--input", canonicalInput, "--dest", canonicalDestination, "--name", options.appName, "--app-version", options.appVersion, "--main-jar", relativeMainJar, "--main-class", options.mainClass];
  let result: CommandOutput;
  try {
    result = await run(runtime, "jpackage", args, repositoryPath, timeoutMs);
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : String(error);
    return { format: options.format, passed: false, summary: `Jpackage failed to launch: ${boundedDiagnostic(diagnostic)}`, diagnostics: [boundedDiagnostic(diagnostic)], partialOutputDirectory: canonicalDestination };
  }
  let sourceStable = false;
  try { sourceStable = before === await directoryFingerprint(canonicalInput); } catch { sourceStable = false; }
  const outputNames: Record<JpackageFormat, string> = { exe: ".exe", msi: ".msi", dmg: ".dmg", pkg: ".pkg", deb: ".deb", rpm: ".rpm" };
  const produced = (await readdir(canonicalDestination, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(outputNames[options.format]));
  const common = { format: options.format, diagnostics: boundedDiagnostics(result.tail), ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}) };
  if (result.exitCode !== 0 || result.timedOut || result.launchErrorCode || !sourceStable || produced.length !== 1) {
    const reason = !sourceStable ? "input changed during packaging" : produced.length !== 1 ? `expected exactly one ${options.format} installer, found ${produced.length}` : result.timedOut ? `timed out after ${timeoutMs} ms` : result.launchErrorCode ? `launch error ${result.launchErrorCode}` : `exit ${result.exitCode}`;
    return { ...common, passed: false, summary: `Jpackage failed (${reason})`, partialOutputDirectory: canonicalDestination };
  }
  const installerPath = join(canonicalDestination, produced[0]!.name);
  const artifactSha256 = await hashFile(installerPath);
  return { ...common, installerPath, artifactSha256, passed: true, summary: `Created ${options.format} installer ${installerPath}` };
}
