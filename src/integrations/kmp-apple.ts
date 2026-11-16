import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createGradleTaskCommand } from "./technology-commands.js";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

export type KmpAppleArtifactKind = "framework" | "xcframework";
export type KmpAppleFrameworkTarget = { target: string; task: string; artifactPath: string; kind: KmpAppleArtifactKind };
export type KmpAppleFrameworkSlice = {
  identifier: string;
  platform: string;
  variant?: string;
  architectures: string[];
  libraryPath: string;
  sha256: string;
};
type KmpAppleFrameworkSliceDescriptor = Omit<KmpAppleFrameworkSlice, "sha256">;
export type KmpAppleFrameworkBuildResult = {
  targets: { target: string; task: string; kind: KmpAppleArtifactKind; artifactPath: string; artifactSha256: string; slices: KmpAppleFrameworkSlice[]; args: string[]; outputFile?: string }[];
  sourceFingerprint: string;
  sourceStable: true;
};
export type KmpAppleRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
export type KmpSwiftPmPackageOptions = {
  repositoryPath: string;
  xcframeworkPath: string;
  outputDirectory: string;
  archiveName: string;
  packageName: string;
  targetName: string;
  archiveUrl: string;
};
export type KmpSwiftPmPackageResult = {
  xcframeworkPath: string;
  xcframeworkSha256: string;
  archivePath: string;
  archiveSha256: string;
  swiftPmChecksum: string;
  manifestPath: string;
  manifestSha256: string;
  slices: KmpAppleFrameworkSlice[];
  outputFiles: string[];
};

const GRADLE_TIMEOUT_MS = 600_000;
const TOOL_TIMEOUT_MS = 30_000;
const PACKAGE_TIMEOUT_MS = 300_000;
const MAX_PLIST_JSON_BYTES = 1_048_576;

function assertAppleHost(): void {
  if (process.platform !== "darwin") throw new Error("Kotlin/Native Apple framework operations require macOS with Xcode Command Line Tools");
}

function inside(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return pathFromRoot !== "" && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}

function repositoryPath(root: string, path: string, label: string): string {
  if (!path?.trim() || path.includes("\0") || isAbsolute(path)) throw new Error(`${label} must be a repository-relative path`);
  const resolved = resolve(root, path);
  if (!inside(root, resolved)) throw new Error(`${label} must stay inside the repository`);
  return resolved;
}

function validateTargets(targets: readonly KmpAppleFrameworkTarget[]): KmpAppleFrameworkTarget[] {
  if (!Array.isArray(targets) || targets.length === 0) throw new Error("At least one KMP Apple framework target is required");
  const taskNames = new Set<string>();
  const artifactPaths = new Set<string>();
  return targets.map((target) => {
    if (!target.target?.trim() || target.target.includes("\0")) throw new Error("Every KMP Apple artifact needs a target label");
    if (!/^[A-Za-z0-9_.:-]+$/u.test(target.task)) throw new Error(`Invalid Gradle task name: ${target.task}`);
    if (target.kind !== "framework" && target.kind !== "xcframework") throw new Error("KMP Apple artifact kind must be framework or xcframework");
    if (taskNames.has(target.task)) throw new Error(`Duplicate KMP Apple Gradle task: ${target.task}`);
    if (artifactPaths.has(target.artifactPath)) throw new Error(`Duplicate KMP Apple artifact path: ${target.artifactPath}`);
    taskNames.add(target.task);
    artifactPaths.add(target.artifactPath);
    return { ...target };
  });
}

function commandText(result: CommandRunResult): string {
  return result.stdout ?? result.tail?.join("\n") ?? "";
}

async function pathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function runCommand(file: string, args: string[], cwd: string, timeoutMs: number, runtime: KmpAppleRuntime): Promise<CommandRunResult> {
  const result = await (runtime.run ?? (async (command, commandArgs, workingDirectory, timeout) => runLoggedCommand({
    file: command, args: commandArgs, cwd: workingDirectory, timeoutMs: timeout, tailLines: 30, printTail: false,
  })))(file, args, cwd, timeoutMs);
  if (result.timedOut) throw new Error(`${file} ${args.join(" ")} timed out${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  if (result.launchErrorCode) throw new Error(`${file} could not be launched (${result.launchErrorCode})${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  return result;
}

async function requireTool(file: string, args: string[], root: string, runtime: KmpAppleRuntime): Promise<void> {
  const result = await runCommand(file, args, root, TOOL_TIMEOUT_MS, runtime);
  if (result.exitCode !== 0) throw new Error(`Required Apple tool check failed: ${file} ${args.join(" ")}${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
}

async function assertAppleTools(root: string, runtime: KmpAppleRuntime, needsLipo: boolean): Promise<void> {
  await requireTool("xcodebuild", ["-version"], root, runtime);
  await requireTool("swift", ["--version"], root, runtime);
  if (needsLipo) await requireTool("xcrun", ["--find", "lipo"], root, runtime);
}

/** Validates XCFramework Info.plist's slice records without assuming target names. */
export function parseKmpXcframeworkLibraries(info: unknown): KmpAppleFrameworkSliceDescriptor[] {
  if (info === null || typeof info !== "object" || Array.isArray(info)) throw new Error("XCFramework Info.plist must contain an object");
  const libraries = (info as Record<string, unknown>).AvailableLibraries;
  if (!Array.isArray(libraries) || libraries.length === 0) throw new Error("XCFramework Info.plist has no AvailableLibraries slices");
  const identifiers = new Set<string>();
  return libraries.map((library) => {
    if (library === null || typeof library !== "object" || Array.isArray(library)) throw new Error("XCFramework slice record must be an object");
    const record = library as Record<string, unknown>;
    const identifier = record.LibraryIdentifier;
    const platform = record.SupportedPlatform;
    const libraryPath = record.LibraryPath;
    const architectures = record.SupportedArchitectures;
    if (typeof identifier !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(identifier) || identifiers.has(identifier)) throw new Error("XCFramework slice has an invalid or duplicate LibraryIdentifier");
    if (typeof platform !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(platform)) throw new Error(`XCFramework slice ${identifier} has an invalid SupportedPlatform`);
    if (typeof libraryPath !== "string" || !libraryPath.trim() || isAbsolute(libraryPath) || libraryPath.split(/[\\/]/u).includes("..")) throw new Error(`XCFramework slice ${identifier} has an unsafe LibraryPath`);
    if (!Array.isArray(architectures) || architectures.length === 0 || architectures.some((architecture) => typeof architecture !== "string" || !/^[A-Za-z0-9_]+$/u.test(architecture))) throw new Error(`XCFramework slice ${identifier} has invalid SupportedArchitectures`);
    if (new Set(architectures).size !== architectures.length) throw new Error(`XCFramework slice ${identifier} has duplicate architectures`);
    const variant = record.SupportedPlatformVariant;
    if (variant !== undefined && (typeof variant !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(variant))) throw new Error(`XCFramework slice ${identifier} has an invalid platform variant`);
    identifiers.add(identifier);
    return { identifier, platform, ...(variant === undefined ? {} : { variant }), architectures: [...architectures] as string[], libraryPath };
  });
}

async function hashArtifact(path: string): Promise<string> {
  const root = await realpath(path);
  const hash = createHash("sha256");
  const visitedDirectories = new Set<string>();
  async function visit(filePath: string, relativePath: string): Promise<void> {
    const info = await lstat(filePath);
    if (info.isSymbolicLink()) {
      const target = await realpath(filePath);
      if (target !== root && !inside(root, target)) throw new Error(`Artifact symlink escapes its root: ${relativePath}`);
      hash.update(`L\0${relativePath}\0${await readlink(filePath)}\0`);
      await visit(target, relativePath);
      return;
    }
    if (info.isDirectory()) {
      hash.update(`D\0${relativePath}\0`);
      const canonicalPath = await realpath(filePath);
      if (visitedDirectories.has(canonicalPath)) return;
      visitedDirectories.add(canonicalPath);
      const entries = (await readdir(filePath)).sort();
      for (const entry of entries) await visit(join(filePath, entry), relativePath === "." ? entry : join(relativePath, entry));
      return;
    }
    if (!info.isFile()) throw new Error(`Unsupported file type in KMP Apple artifact: ${relativePath}`);
    hash.update(`F\0${relativePath}\0${info.size}\0`);
    for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  }
  await visit(root, ".");
  return hash.digest("hex");
}

async function ensureContainedArtifact(root: string, artifactPath: string, label: string): Promise<string> {
  const resolved = repositoryPath(root, artifactPath, label);
  const actual = await realpath(resolved);
  if (!inside(root, actual)) throw new Error(`${label} resolves outside the repository`);
  const stat = await lstat(actual);
  if (!stat.isDirectory() && !stat.isFile()) throw new Error(`${label} must be a file or directory`);
  return actual;
}

async function xcframeworkSlices(root: string, artifact: string, runtime: KmpAppleRuntime): Promise<KmpAppleFrameworkSlice[]> {
  const plistPath = join(artifact, "Info.plist");
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "metafac-kmp-xcframework-"));
  const jsonPath = join(temporaryDirectory, "Info.json");
  try {
    const result = await runCommand("plutil", ["-convert", "json", "-o", jsonPath, plistPath], root, TOOL_TIMEOUT_MS, runtime);
    if (result.exitCode !== 0) throw new Error(`Could not convert XCFramework Info.plist to JSON${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
    const jsonInfo = await lstat(jsonPath);
    if (!jsonInfo.isFile() || jsonInfo.size > MAX_PLIST_JSON_BYTES) throw new Error("XCFramework Info.plist JSON exceeds the supported size");
    const parsed: unknown = JSON.parse(await readFile(jsonPath, "utf8"));
    const slices = parseKmpXcframeworkLibraries(parsed);
    const inspected: KmpAppleFrameworkSlice[] = [];
    for (const slice of slices) {
      const library = resolve(artifact, slice.identifier, slice.libraryPath);
      if (!inside(artifact, library)) throw new Error(`XCFramework slice ${slice.identifier} resolves outside the bundle`);
      const actual = await realpath(library);
      if (!inside(artifact, actual)) throw new Error(`XCFramework slice ${slice.identifier} resolves outside the bundle`);
      inspected.push({ ...slice, sha256: await hashArtifact(actual) });
    }
    return inspected;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function frameworkSlice(root: string, artifact: string, target: string, runtime: KmpAppleRuntime): Promise<KmpAppleFrameworkSlice[]> {
  const executable = join(artifact, basename(artifact, ".framework"));
  const actualExecutable = await realpath(executable);
  if (!inside(artifact, actualExecutable)) throw new Error(`Framework executable for ${target} resolves outside the bundle`);
  const result = await runCommand("xcrun", ["lipo", "-archs", actualExecutable], root, TOOL_TIMEOUT_MS, runtime);
  if (result.exitCode !== 0) throw new Error(`Could not inspect framework architectures for ${target}${result.outputFile ? `; full output: ${result.outputFile}` : ""}`);
  const architectures = commandText(result).trim().split(/\s+/u).filter(Boolean);
  if (architectures.length === 0 || architectures.some((architecture) => !/^[A-Za-z0-9_]+$/u.test(architecture))) throw new Error(`Framework architecture output is malformed for ${target}`);
  return [{ identifier: target, platform: target, architectures, libraryPath: relative(artifact, actualExecutable), sha256: await hashArtifact(actualExecutable) }];
}

/** Builds only caller-selected Gradle framework tasks and hashes the resulting slices. */
export async function buildKmpAppleFrameworks(
  options: { repositoryPath: string; targets: readonly KmpAppleFrameworkTarget[] },
  runtime: KmpAppleRuntime = {},
): Promise<KmpAppleFrameworkBuildResult> {
  assertAppleHost();
  const root = await realpath(resolve(options.repositoryPath));
  const targets = validateTargets(options.targets);
  await assertAppleTools(root, runtime, targets.some(({ kind }) => kind === "framework"));
  const sourceFingerprint = await workingTreeFingerprint(root);
  const results: KmpAppleFrameworkBuildResult["targets"] = [];
  for (const target of targets) {
    repositoryPath(root, target.artifactPath, "Artifact path");
    const command = await createGradleTaskCommand(target.task, root);
    const args = [...command.args, "--console=plain"];
    const commandResult = await runCommand(command.file, args, root, GRADLE_TIMEOUT_MS, runtime);
    if (commandResult.exitCode !== 0) throw new Error(`Gradle task ${target.task} failed${commandResult.outputFile ? `; full output: ${commandResult.outputFile}` : ""}`);
    const artifact = await ensureContainedArtifact(root, target.artifactPath, "Artifact path");
    const slices = target.kind === "xcframework"
      ? await xcframeworkSlices(root, artifact, runtime)
      : await frameworkSlice(root, artifact, target.target, runtime);
    results.push({
      target: target.target, task: target.task, kind: target.kind, artifactPath: target.artifactPath,
      artifactSha256: await hashArtifact(artifact), slices, args,
      ...(commandResult.outputFile ? { outputFile: commandResult.outputFile } : {}),
    });
  }
  if (sourceFingerprint !== await workingTreeFingerprint(root)) throw new Error("KMP Apple framework build changed the source tree");
  return { targets: results, sourceFingerprint, sourceStable: true };
}

function swiftString(value: string): string { return JSON.stringify(value); }

function validateSwiftPmOptions(options: KmpSwiftPmPackageOptions): { archiveUrl: string; archivePath: string; manifestPath: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.zip$/u.test(options.archiveName) || options.archiveName.includes("..")) throw new Error("SwiftPM archiveName must be a simple .zip filename");
  if (!options.packageName?.trim() || options.packageName.includes("\0")) throw new Error("SwiftPM packageName is required");
  if (!options.targetName?.trim() || options.targetName.includes("\0")) throw new Error("SwiftPM targetName is required");
  let archiveUrl: URL;
  try { archiveUrl = new URL(options.archiveUrl); } catch { throw new Error("SwiftPM archiveUrl must be an absolute HTTPS URL"); }
  if (archiveUrl.protocol !== "https:" || archiveUrl.username || archiveUrl.password) throw new Error("SwiftPM archiveUrl must use HTTPS and contain no credentials");
  const outputDirectory = repositoryPath(resolve(options.repositoryPath), options.outputDirectory, "SwiftPM output directory");
  return {
    archiveUrl: archiveUrl.toString(),
    archivePath: join(outputDirectory, options.archiveName),
    manifestPath: join(outputDirectory, "Package.swift"),
  };
}

/** Creates a SwiftPM binary package from an existing XCFramework without publishing it. */
export async function packageKmpAppleFrameworkForSwiftPm(
  options: KmpSwiftPmPackageOptions,
  runtime: KmpAppleRuntime = {},
): Promise<KmpSwiftPmPackageResult> {
  assertAppleHost();
  const root = await realpath(resolve(options.repositoryPath));
  const paths = validateSwiftPmOptions({ ...options, repositoryPath: root });
  const xcframework = await ensureContainedArtifact(root, options.xcframeworkPath, "XCFramework path");
  const outputDirectory = await ensureContainedArtifact(root, options.outputDirectory, "SwiftPM output directory");
  if (!(await lstat(outputDirectory)).isDirectory()) throw new Error("SwiftPM output directory must be a directory");
  if (outputDirectory === xcframework || inside(xcframework, outputDirectory)) throw new Error("SwiftPM output directory must not be inside the XCFramework");
  if (await Promise.all([paths.archivePath, paths.manifestPath].map(pathExists)).then((exists) => exists.some(Boolean))) {
    throw new Error("SwiftPM archive or Package.swift already exists; refusing to overwrite");
  }
  await assertAppleTools(root, runtime, false);
  const xcframeworkSha256 = await hashArtifact(xcframework);
  const slices = await xcframeworkSlices(root, xcframework, runtime);
  if (await pathExists(paths.archivePath)) throw new Error("SwiftPM archive already exists; refusing to overwrite");
  const zipResult = await runCommand("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", xcframework, paths.archivePath], root, PACKAGE_TIMEOUT_MS, runtime);
  if (zipResult.exitCode !== 0) throw new Error(`Could not create SwiftPM XCFramework archive${zipResult.outputFile ? `; full output: ${zipResult.outputFile}` : ""}`);
  if (await hashArtifact(xcframework) !== xcframeworkSha256) throw new Error("XCFramework changed while SwiftPM packaging was running");
  const archiveSha256 = await hashArtifact(paths.archivePath);
  const checksumResult = await runCommand("swift", ["package", "compute-checksum", paths.archivePath], root, PACKAGE_TIMEOUT_MS, runtime);
  if (checksumResult.exitCode !== 0) throw new Error(`SwiftPM checksum calculation failed${checksumResult.outputFile ? `; full output: ${checksumResult.outputFile}` : ""}`);
  const swiftPmChecksum = commandText(checksumResult).trim().split(/\s+/u).at(-1) ?? "";
  if (!/^[a-f0-9]{64}$/u.test(swiftPmChecksum)) throw new Error("SwiftPM returned a malformed archive checksum");
  const manifest = `// swift-tools-version:5.3\nimport PackageDescription\n\nlet package = Package(\n    name: ${swiftString(options.packageName)},\n    products: [\n        .library(name: ${swiftString(options.targetName)}, targets: [${swiftString(options.targetName)}]),\n    ],\n    targets: [\n        .binaryTarget(name: ${swiftString(options.targetName)}, url: ${swiftString(paths.archiveUrl)}, checksum: ${swiftString(swiftPmChecksum)}),\n    ]\n)\n`;
  await writeFile(paths.manifestPath, manifest, { flag: "wx", encoding: "utf8" });
  const packageResult = await runCommand("swift", ["package", "--package-path", dirname(paths.manifestPath), "dump-package"], root, PACKAGE_TIMEOUT_MS, runtime);
  if (packageResult.exitCode !== 0) throw new Error(`Generated SwiftPM manifest is invalid${packageResult.outputFile ? `; full output: ${packageResult.outputFile}` : ""}`);
  return {
    xcframeworkPath: options.xcframeworkPath,
    xcframeworkSha256,
    archivePath: relative(root, paths.archivePath),
    archiveSha256,
    swiftPmChecksum,
    manifestPath: relative(root, paths.manifestPath),
    manifestSha256: await hashArtifact(paths.manifestPath),
    slices,
    outputFiles: [relative(root, paths.archivePath), relative(root, paths.manifestPath)],
  };
}
