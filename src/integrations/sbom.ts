import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

export const MAX_SBOM_TIMEOUT_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_SBOM_BYTES = 64 * 1024 * 1024;
const DIGEST_REFERENCE = /@sha256:[a-f0-9]{64}$/i;

export type SbomFormat = "cyclonedx-json" | "spdx-json";
export type SbomTarget =
  | { kind: "source-directory"; path: string }
  | { kind: "package" | "binary"; path: string }
  | { kind: "image"; reference: string; source: "registry" | "docker" | "podman" | "containerd" };
export type SbomRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };
export type GenerateSbomOptions = {
  repositoryPath: string;
  target: SbomTarget;
  format: SbomFormat;
  outputPath: string;
  timeoutMs?: number;
};
export type SbomResult = {
  passed: boolean;
  outcome: "succeeded" | "tool-error" | "timed-out" | "invalid-output" | "source-changed";
  target: SbomTarget;
  scope: "source" | "deployed-artifact";
  format: SbomFormat;
  generator: { name: "Anchore Syft"; version: string } | null;
  sourceFingerprint: string;
  inputSha256?: string;
  imageDigest?: string;
  sbomPath: string;
  sbomSha256?: string;
  sbomSizeBytes?: number;
  componentCount?: number;
  commands: { operation: "version" | "scan"; exitCode: number; timedOut: boolean; outputFile: string }[];
  summary: string;
};

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_SBOM_TIMEOUT_MS) {
    throw new Error(`SBOM generation timeout must be between 1000 and ${MAX_SBOM_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function validateRelativePath(path: string, label: string): string {
  if (typeof path !== "string" || !path.trim() || path.includes("\0") || isAbsolute(path) || path.includes("\\") || path.split("/").includes("..")) {
    throw new Error(`${label} must be a repository-relative path that stays inside the repository`);
  }
  if (path.split("/").some((part) => [".git", ".beads"].includes(part.toLowerCase()))) throw new Error(`${label} cannot be inside Git or Beads metadata`);
  return path;
}

async function resolveTarget(root: string, target: SbomTarget): Promise<{ source: string; inputPath?: string; inputSha256?: string; imageDigest?: string }> {
  if (!target || typeof target !== "object") throw new Error("An explicit SBOM target is required");
  if (target.kind === "image") {
    if (typeof target.reference !== "string") throw new Error("Image references must be credential-free and pinned to an immutable sha256 digest");
    const digestSeparator = target.reference.lastIndexOf("@");
    if (!DIGEST_REFERENCE.test(target.reference) || /[\s\0]/.test(target.reference) ||
        target.reference.includes("://") || digestSeparator <= 0 || digestSeparator !== target.reference.indexOf("@")) {
      throw new Error("Image references must be credential-free and pinned to an immutable sha256 digest");
    }
    if (!["registry", "docker", "podman", "containerd"].includes(target.source)) throw new Error("Image source must be explicitly selected");
    const digest = target.reference.slice(target.reference.lastIndexOf("@") + 1).toLowerCase();
    return { source: `${target.source}:${target.reference}`, imageDigest: digest };
  }
  if (target.kind !== "source-directory" && target.kind !== "package" && target.kind !== "binary") throw new Error("Unsupported SBOM target kind");
  const relativePath = validateRelativePath(target.path, "SBOM target path");
  const candidate = resolve(root, relativePath);
  if (!within(root, candidate)) throw new Error("SBOM target path must remain inside the repository");
  let details: Awaited<ReturnType<typeof lstat>>;
  try { details = await lstat(candidate); } catch { throw new Error(`SBOM target is missing or unreadable: ${relativePath}`); }
  if (target.kind === "source-directory" ? !details.isDirectory() : !details.isFile()) {
    throw new Error(target.kind === "source-directory" ? "Source SBOM target must be a directory" : "Package or binary SBOM target must be a regular file");
  }
  const path = await realpath(candidate);
  if (!within(root, path)) throw new Error("SBOM target must resolve inside the repository");
  const source = target.kind === "source-directory" ? `dir:${path}` : `file:${path}`;
  return { source, inputPath: path, ...(target.kind === "source-directory" ? {} : { inputSha256: await stableSha256(path) }) };
}

async function prepareOutput(root: string, outputPath: string): Promise<{ absolutePath: string; relativePath: string }> {
  const relativePath = validateRelativePath(outputPath, "SBOM output path");
  if (!relativePath.toLowerCase().endsWith(".json")) throw new Error("SBOM output path must use the .json extension");
  const candidate = resolve(root, relativePath);
  if (!within(root, candidate)) throw new Error("SBOM output path must remain inside the repository");
  let parent: string;
  try { parent = await realpath(dirname(candidate)); }
  catch { throw new Error("SBOM output directory must already exist inside the repository"); }
  if (!within(root, parent)) throw new Error("SBOM output directory must resolve inside the repository");
  const absolutePath = resolve(parent, basename(candidate));
  try { await lstat(absolutePath); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { absolutePath, relativePath: relative(root, absolutePath).split(sep).join("/") };
    }
    throw error;
  }
  throw new Error("SBOM output path already exists; existing output is never overwritten");
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function stableSha256(path: string): Promise<string> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error("SBOM input must be a regular file");
  const digest = await sha256(path);
  const after = await lstat(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw new Error("SBOM input changed while calculating its digest");
  }
  return digest;
}

async function readStableOutput(path: string): Promise<{ contents: Buffer; sha256: string; sizeBytes: number }> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size <= 0n || before.size > BigInt(MAX_SBOM_BYTES)) {
    throw new Error("SBOM output is not a regular file within the 64 MiB size limit");
  }
  const contents = await readFile(path);
  const after = await lstat(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || BigInt(contents.length) !== before.size) {
    throw new Error("SBOM output changed while it was being inspected");
  }
  return { contents, sha256: createHash("sha256").update(contents).digest("hex"), sizeBytes: contents.length };
}

function parseGeneratorVersion(command: CommandOutput): string | undefined {
  if (command.exitCode !== 0 || command.timedOut || command.launchErrorCode) return undefined;
  try {
    const result: unknown = JSON.parse(command.tail.join("\n"));
    if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
    const version = (result as Record<string, unknown>).version;
    return typeof version === "string" && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version) ? version : undefined;
  } catch { return undefined; }
}

function validateSbom(value: unknown, format: SbomFormat): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const document = value as Record<string, unknown>;
  if (format === "cyclonedx-json") {
    if (document.bomFormat !== "CycloneDX" || typeof document.specVersion !== "string" ||
        (document.components !== undefined && !Array.isArray(document.components))) return undefined;
    return Array.isArray(document.components) ? document.components.length : 0;
  }
  if (typeof document.spdxVersion !== "string" || !document.spdxVersion.startsWith("SPDX-") ||
      typeof document.SPDXID !== "string" || !Array.isArray(document.packages)) return undefined;
  return document.packages.length;
}

function commandRecord(operation: "version" | "scan", command: CommandOutput) {
  return { operation, exitCode: command.exitCode, timedOut: command.timedOut ?? false, outputFile: command.outputFile };
}

function initialOutcome(command: CommandOutput): SbomResult["outcome"] {
  if (command.timedOut) return "timed-out";
  if (command.exitCode !== 0 || command.launchErrorCode) return "tool-error";
  return "succeeded";
}

/** Generates an SPDX or CycloneDX SBOM for one explicitly selected source tree or deployed artifact. */
export async function generateSbom(options: GenerateSbomOptions, runtime: SbomRuntime = {}): Promise<SbomResult> {
  if (!options.repositoryPath?.trim() || options.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  if (options.format !== "cyclonedx-json" && options.format !== "spdx-json") throw new Error("SBOM format must be cyclonedx-json or spdx-json");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const root = await realpath(resolve(options.repositoryPath));
  const target = Object.freeze({ ...options.target }) as SbomTarget;
  const resolvedTarget = await resolveTarget(root, target);
  const output = await prepareOutput(root, options.outputPath);
  if (resolvedTarget.inputPath && output.absolutePath === resolvedTarget.inputPath) throw new Error("SBOM output cannot replace its selected input");
  const sourceFingerprint = await workingTreeFingerprint(root);
  const commands: SbomResult["commands"] = [];
  let generatorVersion: string | undefined;
  let outcome: SbomResult["outcome"] = "succeeded";
  let componentCount: number | undefined;
  let sbomSha256: string | undefined;
  let sbomSizeBytes: number | undefined;
  const runCommand = runtime.run ?? runLoggedCommand;
  try {
    const command = await runCommand({ file: "syft", args: ["version", "--output", "json"], cwd: root, timeoutMs, tailLines: 10, printTail: false });
    commands.push(commandRecord("version", command));
    generatorVersion = parseGeneratorVersion(command);
    if (!generatorVersion) outcome = initialOutcome(command) === "succeeded" ? "tool-error" : initialOutcome(command);
  } catch { outcome = "tool-error"; }
  if (outcome === "succeeded") {
    const args = ["scan", resolvedTarget.source, "--output", `${options.format}=${output.absolutePath}`, "--quiet"];
    if (target.kind === "source-directory" && resolvedTarget.inputPath) args.push("--base-path", resolvedTarget.inputPath);
    try {
      const command = await runCommand({ file: "syft", args, cwd: root, timeoutMs, tailLines: 30, printTail: false });
      commands.push(commandRecord("scan", command));
      outcome = initialOutcome(command);
    } catch { outcome = "tool-error"; }
  }
  if (outcome === "succeeded") {
    try {
      const outputPath = await realpath(output.absolutePath);
      if (!within(root, outputPath)) throw new Error("SBOM output resolved outside the repository");
      const inspected = await readStableOutput(outputPath);
      const document = JSON.parse(inspected.contents.toString("utf8")) as unknown;
      componentCount = validateSbom(document, options.format);
      if (componentCount === undefined) outcome = "invalid-output";
      else {
        sbomSha256 = inspected.sha256;
        sbomSizeBytes = inspected.sizeBytes;
      }
    } catch { outcome = "invalid-output"; }
  }
  let sourceStable = false;
  try {
    sourceStable = sourceFingerprint === await workingTreeFingerprint(root);
    if (resolvedTarget.inputPath && target.kind !== "source-directory") sourceStable &&= resolvedTarget.inputSha256 === await stableSha256(resolvedTarget.inputPath);
    if (resolvedTarget.inputPath && target.kind === "source-directory") {
      const currentPath = await realpath(resolvedTarget.inputPath);
      sourceStable &&= within(root, currentPath);
    }
  } catch { sourceStable = false; }
  if (!sourceStable) outcome = "source-changed";
  return {
    passed: outcome === "succeeded",
    outcome,
    target,
    scope: target.kind === "source-directory" ? "source" : "deployed-artifact",
    format: options.format,
    generator: generatorVersion ? { name: "Anchore Syft", version: generatorVersion } : null,
    sourceFingerprint,
    ...(resolvedTarget.inputSha256 ? { inputSha256: resolvedTarget.inputSha256 } : {}),
    ...(resolvedTarget.imageDigest ? { imageDigest: resolvedTarget.imageDigest } : {}),
    sbomPath: output.relativePath,
    ...(sbomSha256 ? { sbomSha256 } : {}),
    ...(sbomSizeBytes !== undefined ? { sbomSizeBytes } : {}),
    ...(componentCount !== undefined ? { componentCount } : {}),
    commands,
    summary: outcome === "succeeded" ? `Generated ${options.format} SBOM for ${target.kind} (${componentCount} components)` : `SBOM generation ${outcome}`,
  };
}
