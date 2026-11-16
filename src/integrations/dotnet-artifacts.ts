import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, realpath, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { SaxesParser } from "saxes";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { runSecretCommand, type HostSecretProvider } from "./secret-command.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

export const MAX_DOTNET_ARTIFACT_TIMEOUT_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 300_000;
const AUTH_TIMEOUT_MS = 30_000;
const SECRET_TIMEOUT_MS = 30_000;
const MAX_PACKAGE_ENTRIES = 50_000;
const MAX_PACKAGE_UNCOMPRESSED_BYTES = 8 * 1024 * 1024 * 1024;
const MAX_NUSPEC_BYTES = 1024 * 1024;
const MAX_OUTPUT_FILES = 10_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024 * 1024;
const PROJECT_EXTENSIONS = new Set([".csproj", ".fsproj", ".vbproj"]);

export type DotnetArtifactRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult>;
};

export type DotnetArtifactFile = { path: string; sha256: string; sizeBytes: number; kind: "nupkg" | "snupkg" | "publish-file" };
export type NugetPackageInspection = {
  packageId: string;
  version: string;
  targetFrameworks: string[];
  entries: string[];
  uncompressedBytes: number;
};
export type DotnetArtifactCommand = {
  args: string[];
  exitCode: number | null;
  timedOut: boolean;
  launchErrorCode?: string;
  outputFile?: string;
  lineCount?: number;
};
export type DotnetPackOptions = {
  repositoryPath: string;
  targetPath: string;
  outputPath: string;
  configuration?: string;
  targetFramework?: string;
  runtimeIdentifier?: string;
  timeoutMs?: number;
};
export type DotnetPublishOptions = {
  repositoryPath: string;
  targetPath: string;
  outputPath: string;
  configuration?: string;
  targetFramework: string;
  runtimeIdentifier?: string;
  selfContained?: boolean;
  timeoutMs?: number;
};
export type DotnetPackResult = {
  operation: "pack";
  passed: boolean;
  outcome: "succeeded" | "failed" | "timed-out" | "tool-error" | "invalid-output" | "source-changed";
  targetPath: string;
  configuration: string;
  targetFramework: string | null;
  runtimeIdentifier: string | null;
  outputDirectory: string;
  artifacts: (DotnetArtifactFile & { kind: "nupkg" | "snupkg"; inspection?: NugetPackageInspection })[];
  sourceFingerprint: string;
  sourceStable: boolean;
  command?: DotnetArtifactCommand;
  summary: string;
};
export type DotnetPublishResult = {
  operation: "publish";
  passed: boolean;
  outcome: DotnetPackResult["outcome"];
  targetPath: string;
  configuration: string;
  targetFramework: string;
  runtimeIdentifier: string | null;
  selfContained: boolean;
  outputDirectory: string;
  files: (DotnetArtifactFile & { kind: "publish-file" })[];
  sourceFingerprint: string;
  sourceStable: boolean;
  command?: DotnetArtifactCommand;
  summary: string;
};

export type DotnetPackagePublishAuthorizationRequest = Readonly<{
  repositoryPath: string;
  packagePath: string;
  packageSha256: string;
  packageId: string;
  packageVersion: string;
  destinationUrl: string;
  sourceFingerprint: string;
}>;
export type DotnetPackagePublishResult = Readonly<{
  outcome: "succeeded" | "failed" | "unknown";
  packagePath: string;
  packageSha256: string;
  packageId: string;
  packageVersion: string;
  destinationUrl: string;
  exitCode: number;
  timedOut: boolean;
  sourceStable: boolean;
  packageStable: boolean;
  summary: string;
}>;

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_DOTNET_ARTIFACT_TIMEOUT_MS) {
    throw new Error(`.NET artifact timeout must be between 1000 and ${MAX_DOTNET_ARTIFACT_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

function validateToken(value: string, label: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

function validateTargetPath(value: string): void {
  if (!value?.trim() || isAbsolute(value) || value.includes("\\") || value.includes("\0") || value.split("/").includes("..")) {
    throw new Error(".NET target must be a repository-relative project path");
  }
}

async function resolveProject(repositoryRoot: string, targetPath: string): Promise<{ path: string; absolute: string }> {
  validateTargetPath(targetPath);
  const absolute = resolve(repositoryRoot, targetPath);
  if (!isWithin(repositoryRoot, absolute)) throw new Error(".NET target must remain inside the repository");
  const details = await lstat(absolute);
  if (!details.isFile() || details.isSymbolicLink()) throw new Error(".NET target must be a regular project file");
  const canonical = await realpath(absolute);
  if (!isWithin(repositoryRoot, canonical) || !PROJECT_EXTENSIONS.has(extname(canonical).toLowerCase())) {
    throw new Error(".NET target must be a contained .csproj, .fsproj, or .vbproj file");
  }
  return { path: relative(repositoryRoot, canonical).split(sep).join("/"), absolute: canonical };
}

async function prepareOutputDirectory(repositoryRoot: string, outputPath: string): Promise<string> {
  if (!outputPath?.trim() || isAbsolute(outputPath) || outputPath.includes("\\") || outputPath.includes("\0") || outputPath.split("/").includes("..")) {
    throw new Error("Output path must be repository-relative and cannot escape the repository");
  }
  const output = resolve(repositoryRoot, outputPath);
  if (!isWithin(repositoryRoot, output) || output === repositoryRoot) throw new Error("Output path must be a non-root directory inside the repository");
  await mkdir(dirname(output), { recursive: true });
  const parent = await realpath(dirname(output));
  if (!isWithin(repositoryRoot, parent)) throw new Error("Output path parent must resolve inside the repository");
  try {
    const details = await lstat(output);
    if (!details.isDirectory() || details.isSymbolicLink()) throw new Error("Output path must be a real directory");
    if ((await readdir(output)).length > 0) throw new Error("Output directory must be empty; refusing to overwrite or mix artifacts");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      await mkdir(output);
    } else {
      throw error;
    }
  }
  const canonical = await realpath(output);
  if (!isWithin(repositoryRoot, canonical)) throw new Error("Output directory must resolve inside the repository");
  return canonical;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function hashStableFile(path: string): Promise<{ sha256: string; sizeBytes: number }> {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Artifact is not a regular file of a supported size");
  const sha256 = await hashFile(path);
  const after = await lstat(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw new Error("Artifact changed while calculating its digest");
  }
  return { sha256, sizeBytes: Number(before.size) };
}

async function readAt(handle: Awaited<ReturnType<typeof open>>, position: number, length: number): Promise<Buffer> {
  if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_PACKAGE_UNCOMPRESSED_BYTES) {
    throw new Error("NuGet package ZIP offsets are invalid or exceed safety limits");
  }
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) throw new Error("NuGet package ZIP is truncated");
  return buffer;
}

function zipPath(name: string): string {
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").includes("..")) {
    throw new Error("NuGet package contains an unsafe ZIP entry path");
  }
  return name;
}

type ZipEntry = { name: string; flags: number; compression: number; compressedSize: number; uncompressedSize: number; localHeaderOffset: number };

async function packageEntries(handle: Awaited<ReturnType<typeof open>>, fileSize: number): Promise<{ entries: ZipEntry[]; centralDirectoryOffset: number }> {
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readAt(handle, fileSize - tailLength, tailLength);
  let endOffset = -1;
  for (let offset = tail.length - 22; offset >= 0; offset--) {
    if (tail.readUInt32LE(offset) !== 0x06054b50) continue;
    if (offset + 22 + tail.readUInt16LE(offset + 20) === tail.length) { endOffset = offset; break; }
  }
  if (endOffset < 0) throw new Error("NuGet package has no valid ZIP end record");
  const disk = tail.readUInt16LE(endOffset + 4);
  const centralDisk = tail.readUInt16LE(endOffset + 6);
  const diskEntries = tail.readUInt16LE(endOffset + 8);
  const entryCount = tail.readUInt16LE(endOffset + 10);
  const centralDirectorySize = tail.readUInt32LE(endOffset + 12);
  const centralDirectoryOffset = tail.readUInt32LE(endOffset + 16);
  const absoluteEndOffset = fileSize - tailLength + endOffset;
  if (disk || centralDisk || diskEntries !== entryCount || entryCount === 0xffff || entryCount > MAX_PACKAGE_ENTRIES ||
      centralDirectorySize === 0xffffffff || centralDirectoryOffset === 0xffffffff ||
      centralDirectoryOffset + centralDirectorySize > absoluteEndOffset) {
    throw new Error("NuGet package ZIP uses unsupported multi-disk, ZIP64, or oversized directory features");
  }
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let position = centralDirectoryOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index++) {
    const header = await readAt(handle, position, 46);
    if (header.readUInt32LE(0) !== 0x02014b50) throw new Error("NuGet package ZIP central directory is malformed");
    const flags = header.readUInt16LE(8);
    const compression = header.readUInt16LE(10);
    const compressedSize = header.readUInt32LE(20);
    const uncompressedSize = header.readUInt32LE(24);
    const nameLength = header.readUInt16LE(28);
    const extraLength = header.readUInt16LE(30);
    const commentLength = header.readUInt16LE(32);
    const localHeaderOffset = header.readUInt32LE(42);
    if ((flags & 1) || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error("NuGet package ZIP uses encryption or unsupported ZIP64 entries");
    }
    const nameBytes = await readAt(handle, position + 46, nameLength);
    let name: string;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes); }
    catch { throw new Error("NuGet package ZIP entry names must be valid UTF-8"); }
    name = zipPath(name);
    if (names.has(name)) throw new Error("NuGet package ZIP contains duplicate entry paths");
    names.add(name);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_PACKAGE_UNCOMPRESSED_BYTES) throw new Error("NuGet package contents exceed the 8 GiB inspection limit");
    entries.push({ name, flags, compression, compressedSize, uncompressedSize, localHeaderOffset });
    position += 46 + nameLength + extraLength + commentLength;
  }
  if (position > centralDirectoryOffset + centralDirectorySize) throw new Error("NuGet package ZIP central directory exceeds its declared size");
  if (position !== centralDirectoryOffset + centralDirectorySize) throw new Error("NuGet package ZIP central directory has trailing data");
  return { entries, centralDirectoryOffset };
}

async function readNuspec(handle: Awaited<ReturnType<typeof open>>, entry: ZipEntry, fileSize: number): Promise<string> {
  if (entry.uncompressedSize > MAX_NUSPEC_BYTES || entry.compressedSize > MAX_NUSPEC_BYTES || (entry.compression !== 0 && entry.compression !== 8)) {
    throw new Error("NuGet package nuspec exceeds limits or uses an unsupported compression method");
  }
  const local = await readAt(handle, entry.localHeaderOffset, 30);
  if (local.readUInt32LE(0) !== 0x04034b50) throw new Error("NuGet package nuspec local header is malformed");
  const flags = local.readUInt16LE(6);
  const compression = local.readUInt16LE(8);
  const nameLength = local.readUInt16LE(26);
  const extraLength = local.readUInt16LE(28);
  if ((flags & 1) || flags !== entry.flags || compression !== entry.compression) throw new Error("NuGet package nuspec local header does not match its directory entry");
  const localName = await readAt(handle, entry.localHeaderOffset + 30, nameLength);
  if (new TextDecoder("utf-8", { fatal: true }).decode(localName) !== entry.name) throw new Error("NuGet package nuspec local path does not match its directory entry");
  const contentOffset = entry.localHeaderOffset + 30 + nameLength + extraLength;
  if (contentOffset + entry.compressedSize > fileSize) throw new Error("NuGet package nuspec content is truncated");
  const compressed = await readAt(handle, contentOffset, entry.compressedSize);
  const content = entry.compression === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_NUSPEC_BYTES });
  if (content.length !== entry.uncompressedSize) throw new Error("NuGet package nuspec size does not match its ZIP directory entry");
  return content.toString("utf8");
}

function parseNuspec(xml: string): { packageId: string; version: string; targetFrameworks: string[] } {
  const parser = new SaxesParser({ xmlns: false });
  const stack: string[] = [];
  const frameworks = new Set<string>();
  let packageId = "";
  let version = "";
  let rootSeen = false;
  let hasDoctype = false;
  let parserError: Error | undefined;
  parser.on("error", (error) => { parserError ??= error; });
  parser.on("doctype", () => { hasDoctype = true; });
  parser.on("opentag", (tag) => {
    const name = tag.name.toLowerCase().split(":").at(-1)!;
    stack.push(name);
    if (stack.length > 32) throw new Error("NuGet nuspec XML nesting exceeds the safety limit");
    if (stack.length === 1) rootSeen = name === "package";
    if (stack.join("/") === "package/metadata/dependencies/group") {
      const attributes = tag.attributes as Record<string, string>;
      const framework = attributes.targetFramework?.trim();
      if (framework && framework.toLowerCase() !== "any") frameworks.add(framework);
    }
  });
  parser.on("text", (text) => {
    const path = stack.join("/");
    if (path === "package/metadata/id") packageId += text;
    if (path === "package/metadata/version") version += text;
  });
  parser.on("closetag", () => { stack.pop(); });
  try { parser.write(xml).close(); } catch { throw new Error("NuGet package nuspec is invalid XML"); }
  if (parserError || hasDoctype || !rootSeen || stack.length) throw new Error("NuGet package nuspec is invalid or uses a forbidden document type");
  if (!packageId.trim() || !version.trim() || packageId.length > 256 || version.length > 128) throw new Error("NuGet package nuspec is missing a valid ID or version");
  return { packageId: packageId.trim(), version: version.trim(), targetFrameworks: [...frameworks].sort() };
}

async function inspectNugetPackage(packagePath: string): Promise<NugetPackageInspection> {
  const handle = await open(packagePath, "r");
  try {
    const details = await handle.stat();
    if (!details.isFile() || details.size < 22 || details.size > Number.MAX_SAFE_INTEGER) throw new Error("NuGet package ZIP size is invalid");
    const { entries } = await packageEntries(handle, details.size);
    const nuspecs = entries.filter((entry) => entry.name.toLowerCase().endsWith(".nuspec") && !entry.name.includes("/"));
    if (nuspecs.length !== 1) throw new Error("NuGet package must contain exactly one root nuspec file");
    const nuspec = parseNuspec(await readNuspec(handle, nuspecs[0]!, details.size));
    const contentFrameworks = entries.flatMap(({ name }) => {
      const parts = name.split("/");
      const top = parts[0]?.toLowerCase();
      const index = ["lib", "ref", "build", "buildmultitargeting", "buildtransitive", "tools"].includes(top ?? "") ? 1 : top === "contentfiles" ? 2 : -1;
      const value = index >= 0 ? parts[index] : undefined;
      return value && value.toLowerCase() !== "any" ? [value] : [];
    });
    const targetFrameworks = [...new Set([...nuspec.targetFrameworks, ...contentFrameworks])].sort();
    return {
      packageId: nuspec.packageId,
      version: nuspec.version,
      targetFrameworks,
      entries: entries.map((entry) => entry.name),
      uncompressedBytes: entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0),
    };
  } finally {
    await handle.close();
  }
}

async function listOutputFiles(repositoryRoot: string, outputDirectory: string): Promise<{ path: string; absolutePath: string; sha256: string; sizeBytes: number }[]> {
  const files: { path: string; absolutePath: string; sha256: string; sizeBytes: number }[] = [];
  const pending = [outputDirectory];
  let totalBytes = 0;
  while (pending.length) {
    const directory = pending.pop()!;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(".NET output contains a symbolic link");
      if (entry.isDirectory()) {
        pending.push(absolutePath);
      } else if (entry.isFile()) {
        if (files.length >= MAX_OUTPUT_FILES) throw new Error(".NET output contains too many files to inspect");
        const file = await realpath(absolutePath);
        if (!isWithin(repositoryRoot, file)) throw new Error(".NET output file resolves outside the repository");
        const digest = await hashStableFile(file);
        totalBytes += digest.sizeBytes;
        if (totalBytes > MAX_OUTPUT_BYTES) throw new Error(".NET output exceeds the 16 GiB inspection limit");
        files.push({ path: relative(repositoryRoot, file).split(sep).join("/"), absolutePath: file, ...digest });
      } else {
        throw new Error(".NET output contains an unsupported filesystem entry");
      }
    }
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function commandRecord(args: string[], result: CommandRunResult): DotnetArtifactCommand {
  return {
    args,
    exitCode: result.exitCode,
    timedOut: result.timedOut ?? false,
    ...(result.launchErrorCode ? { launchErrorCode: result.launchErrorCode } : {}),
    ...(result.outputFile ? { outputFile: result.outputFile } : {}),
    ...(result.lineCount === undefined ? {} : { lineCount: result.lineCount }),
  };
}

const runCommand: NonNullable<DotnetArtifactRuntime["run"]> = (file, args, cwd, timeoutMs) => runLoggedCommand({
  file, args, cwd, timeoutMs, tailLines: 20, printTail: false,
});

function baseArgs(operation: "pack" | "publish", projectPath: string, configuration: string, outputDirectory: string): string[] {
  return [operation, projectPath, "--configuration", configuration, "--output", outputDirectory, "--nologo", "--verbosity", "minimal"];
}

function resultOutcome(command: CommandRunResult): DotnetPackResult["outcome"] | undefined {
  if (command.launchErrorCode) return "tool-error";
  if (command.timedOut) return "timed-out";
  if (command.exitCode !== 0) return "failed";
  return undefined;
}

function summary(outcome: DotnetPackResult["outcome"]): string {
  if (outcome === "succeeded") return ".NET artifact operation completed and outputs were inspected";
  if (outcome === "timed-out") return ".NET artifact command timed out; inspect partial output before retrying";
  if (outcome === "tool-error") return ".NET SDK could not be run";
  if (outcome === "invalid-output") return ".NET command succeeded but output artifacts could not be inspected safely";
  if (outcome === "source-changed") return ".NET artifact operation changed repository source";
  return ".NET artifact command failed; inspect partial output before retrying";
}

async function runDotnetBuild(
  operation: "pack" | "publish",
  options: DotnetPackOptions | DotnetPublishOptions,
  runtime: DotnetArtifactRuntime,
): Promise<{ root: string; project: { path: string; absolute: string }; outputDirectory: string; sourceFingerprint: string; timeoutMs: number; command?: CommandRunResult; args: string[]; outcome: DotnetPackResult["outcome"]; sourceStable: boolean }> {
  if (!options.repositoryPath?.trim() || options.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  const root = await realpath(resolve(options.repositoryPath));
  const project = await resolveProject(root, options.targetPath);
  const configuration = validateToken(options.configuration ?? "Release", "Configuration");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const outputDirectory = await prepareOutputDirectory(root, options.outputPath);
  const sourceFingerprint = await workingTreeFingerprint(root);
  const args = baseArgs(operation, project.absolute, configuration, outputDirectory);
  if (operation === "pack") {
    const packOptions = options as DotnetPackOptions;
    if (packOptions.targetFramework) args.push(`-p:TargetFrameworks=${validateToken(packOptions.targetFramework, "Target framework")}`);
    if (packOptions.runtimeIdentifier) args.push("--runtime", validateToken(packOptions.runtimeIdentifier, "Runtime identifier"));
  } else {
    const publishOptions = options as DotnetPublishOptions;
    args.push("--framework", validateToken(publishOptions.targetFramework, "Target framework"));
    if (publishOptions.runtimeIdentifier) args.push("--runtime", validateToken(publishOptions.runtimeIdentifier, "Runtime identifier"));
    args.push(publishOptions.selfContained ? "--self-contained" : "--no-self-contained");
  }
  let command: CommandRunResult | undefined;
  let outcome: DotnetPackResult["outcome"] = "succeeded";
  try {
    command = await (runtime.run ?? runCommand)("dotnet", args, root, timeoutMs);
    outcome = resultOutcome(command) ?? "succeeded";
  } catch {
    outcome = "tool-error";
  }
  let sourceStable = false;
  try { sourceStable = sourceFingerprint === await workingTreeFingerprint(root); } catch { sourceStable = false; }
  if (!sourceStable) outcome = "source-changed";
  return { root, project, outputDirectory, sourceFingerprint, timeoutMs, command, args, outcome, sourceStable };
}

/** Packs one selected project, inventories every output, and inspects each .nupkg without extracting paths. */
export async function packDotnetProject(options: DotnetPackOptions, runtime: DotnetArtifactRuntime = {}): Promise<DotnetPackResult> {
  const configuration = validateToken(options.configuration ?? "Release", "Configuration");
  const targetFramework = options.targetFramework ? validateToken(options.targetFramework, "Target framework") : null;
  const runtimeIdentifier = options.runtimeIdentifier ? validateToken(options.runtimeIdentifier, "Runtime identifier") : null;
  const run = await runDotnetBuild("pack", options, runtime);
  let outcome = run.outcome;
  const artifacts: DotnetPackResult["artifacts"] = [];
  if (outcome === "succeeded") {
    try {
      const files = await listOutputFiles(run.root, run.outputDirectory);
      const packages = files.filter((file) => file.path.toLowerCase().endsWith(".nupkg"));
      if (!packages.some((file) => !file.path.toLowerCase().endsWith(".snupkg"))) throw new Error("dotnet pack produced no .nupkg package");
      for (const file of packages) {
        const isSymbols = file.path.toLowerCase().endsWith(".snupkg");
        artifacts.push({
          path: file.path,
          sha256: file.sha256,
          sizeBytes: file.sizeBytes,
          kind: isSymbols ? "snupkg" : "nupkg",
          ...(!isSymbols ? { inspection: await inspectNugetPackage(file.absolutePath) } : {}),
        });
      }
      if (run.sourceFingerprint !== await workingTreeFingerprint(run.root)) outcome = "source-changed";
    } catch {
      outcome = "invalid-output";
    }
  }
  return {
    operation: "pack",
    passed: outcome === "succeeded",
    outcome,
    targetPath: run.project.path,
    configuration,
    targetFramework,
    runtimeIdentifier,
    outputDirectory: run.outputDirectory,
    artifacts,
    sourceFingerprint: run.sourceFingerprint,
    sourceStable: run.sourceStable && outcome !== "source-changed",
    ...(run.command ? { command: commandRecord(run.args, run.command) } : {}),
    summary: summary(outcome),
  };
}

/** Publishes one selected project to a new/empty output directory and hashes all regular output files. */
export async function publishDotnetProject(options: DotnetPublishOptions, runtime: DotnetArtifactRuntime = {}): Promise<DotnetPublishResult> {
  const configuration = validateToken(options.configuration ?? "Release", "Configuration");
  const targetFramework = validateToken(options.targetFramework, "Target framework");
  const runtimeIdentifier = options.runtimeIdentifier ? validateToken(options.runtimeIdentifier, "Runtime identifier") : null;
  const selfContained = options.selfContained ?? false;
  const run = await runDotnetBuild("publish", { ...options, selfContained }, runtime);
  let outcome = run.outcome;
  let files: DotnetPublishResult["files"] = [];
  if (outcome === "succeeded") {
    try {
      const inventory = await listOutputFiles(run.root, run.outputDirectory);
      if (!inventory.length) throw new Error("dotnet publish produced no files");
      files = inventory.map(({ path, sha256, sizeBytes }) => ({ path, sha256, sizeBytes, kind: "publish-file" }));
      if (run.sourceFingerprint !== await workingTreeFingerprint(run.root)) outcome = "source-changed";
    } catch {
      outcome = "invalid-output";
    }
  }
  return {
    operation: "publish",
    passed: outcome === "succeeded",
    outcome,
    targetPath: run.project.path,
    configuration,
    targetFramework,
    runtimeIdentifier,
    selfContained,
    outputDirectory: run.outputDirectory,
    files,
    sourceFingerprint: run.sourceFingerprint,
    sourceStable: run.sourceStable && outcome !== "source-changed",
    ...(run.command ? { command: commandRecord(run.args, run.command) } : {}),
    summary: summary(outcome),
  };
}

function canonicalDestination(value: string): string {
  if (!value?.trim() || value.includes("\0")) throw new Error("NuGet publication destination is required");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("NuGet publication destination must be an HTTPS URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("NuGet publication destination must use HTTPS and contain no credentials, query, or fragment");
  return url.toString();
}

function bounded<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function secretNugetConfig(destinationUrl: string): string {
  const escaped = destinationUrl.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  return `<?xml version="1.0" encoding="utf-8"?>\n<configuration><packageSources><clear /><add key="metafac-publish" value="${escaped}" /></packageSources></configuration>\n`;
}

/** Remote NuGet push is host-only: bind authorization to exact package/source/destination and keep the API key in the child environment. */
export async function pushDotnetPackage(
  options: {
    repositoryPath: string;
    packagePath: string;
    expectedPackageSha256: string;
    sourceFingerprint: string;
    destinationUrl: string;
    apiKeySecretName: string;
    timeoutMs?: number;
  },
  authorizeDestination: (request: DotnetPackagePublishAuthorizationRequest) => Promise<boolean>,
  secretProvider: HostSecretProvider,
): Promise<DotnetPackagePublishResult> {
  if (!options.repositoryPath?.trim() || !options.repositoryPath || options.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  if (!/^[a-f0-9]{64}$/.test(options.expectedPackageSha256)) throw new Error("Expected package digest must be a lowercase SHA-256 value");
  if (!options.sourceFingerprint?.trim()) throw new Error("Source fingerprint from the successful package build is required");
  if (!options.apiKeySecretName?.trim() || options.apiKeySecretName.includes("\0")) throw new Error("NuGet API-key secret name is required");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const repositoryRoot = await realpath(resolve(options.repositoryPath));
  validateTargetPath(options.packagePath);
  const packageFile = resolve(repositoryRoot, options.packagePath);
  if (!isWithin(repositoryRoot, packageFile) || extname(packageFile).toLowerCase() !== ".nupkg" || packageFile.toLowerCase().endsWith(".snupkg")) {
    throw new Error("Only a repository-contained .nupkg artifact can be published (symbol packages are excluded)");
  }
  const packageDetails = await lstat(packageFile);
  if (!packageDetails.isFile() || packageDetails.isSymbolicLink()) throw new Error("NuGet package must be a regular file inside the repository");
  const packageCanonical = await realpath(packageFile);
  if (!isWithin(repositoryRoot, packageCanonical)) throw new Error("NuGet package must resolve inside the repository");
  const destinationUrl = canonicalDestination(options.destinationUrl);
  const inspection = await inspectNugetPackage(packageCanonical);
  const packageDigest = await hashStableFile(packageCanonical);
  if (packageDigest.sha256 !== options.expectedPackageSha256) throw new Error("NuGet package changed since the successful build inspection");
  if (await workingTreeFingerprint(repositoryRoot) !== options.sourceFingerprint) throw new Error("Repository source changed since package build");
  const request = Object.freeze({
    repositoryPath: repositoryRoot,
    packagePath: relative(repositoryRoot, packageCanonical).split(sep).join("/"),
    packageSha256: packageDigest.sha256,
    packageId: inspection.packageId,
    packageVersion: inspection.version,
    destinationUrl,
    sourceFingerprint: options.sourceFingerprint,
  });
  if (!await bounded(authorizeDestination(request), AUTH_TIMEOUT_MS, "NuGet destination authorization")) throw new Error("NuGet publication destination was not authorized");
  if (await workingTreeFingerprint(repositoryRoot) !== options.sourceFingerprint) throw new Error("Repository source changed after NuGet destination authorization");
  if ((await hashStableFile(packageCanonical)).sha256 !== packageDigest.sha256) throw new Error("NuGet package changed after destination authorization");
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "metafac-nuget-push-"));
  const configPath = join(temporaryDirectory, "NuGet.Config");
  let command: Awaited<ReturnType<typeof runSecretCommand>>;
  try {
    await writeFile(configPath, secretNugetConfig(destinationUrl), { encoding: "utf8", mode: 0o600, flag: "wx" });
    const args = ["nuget", "push", packageCanonical, "--source", destinationUrl, "--configfile", configPath, "--timeout", String(Math.ceil(timeoutMs / 1000))];
    const boundedProvider: HostSecretProvider = {
      getAuthorizedSecret(request) {
        return bounded(secretProvider.getAuthorizedSecret(request), SECRET_TIMEOUT_MS, "NuGet API-key authorization");
      },
    };
    command = await runSecretCommand({
      operation: {
        id: "dotnet-nuget-push",
        purpose: `Publish ${inspection.packageId} ${inspection.version} (${packageDigest.sha256}) to ${destinationUrl}`,
        repositoryPath: repositoryRoot,
      },
      file: "dotnet",
      args,
      cwd: repositoryRoot,
      secrets: [{ name: options.apiKeySecretName, environmentVariable: "NUGET_API_KEY" }],
      timeoutMs,
    }, boundedProvider);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  let sourceStable = false;
  let packageStable = false;
  try {
    sourceStable = await workingTreeFingerprint(repositoryRoot) === options.sourceFingerprint;
    packageStable = (await hashStableFile(packageCanonical)).sha256 === packageDigest.sha256;
  } catch { sourceStable = false; packageStable = false; }
  const outcome: DotnetPackagePublishResult["outcome"] = command.launchErrorCode ? "failed" :
    command.timedOut || command.exitCode !== 0 || !sourceStable || !packageStable ? "unknown" : "succeeded";
  return {
    outcome,
    packagePath: request.packagePath,
    packageSha256: packageDigest.sha256,
    packageId: inspection.packageId,
    packageVersion: inspection.version,
    destinationUrl,
    exitCode: command.exitCode,
    timedOut: command.timedOut,
    sourceStable,
    packageStable,
    summary: outcome === "succeeded" ? "NuGet package push completed with stable source and package" : outcome === "failed" ? "NuGet package push could not start" : "NuGet package push outcome is unknown; inspect the destination before retrying",
  };
}
