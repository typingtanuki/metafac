import { createHash } from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { createRustCommand, type RustCommand } from "./rust-commands.js";

const execFile = promisify(nodeExecFile);
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export type RustPackageOptions = {
  repositoryPath: string;
  workspacePath?: string;
  packages: string[];
  timeoutMs?: number;
};

export type RustPackageListResult = {
  workspacePath: string;
  packages: Array<{ name: string; version: string; manifestPath: string; manifestSha256: string; files: string[] }>;
};

export type RustPackageVerificationResult = {
  workspacePath: string;
  packages: Array<{ name: string; version: string; manifestPath: string; manifestSha256: string; artifactName: string; artifactSha256: string }>;
  passed: boolean;
  provenance: "not-assessed";
  summary: string;
};

export type RustPackageRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{
    exitCode: number | null;
    stdout?: string;
    stderr?: string;
    timedOut?: boolean;
    launchErrorCode?: string;
  }>;
};

type ProcessResult = { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean; launchErrorCode?: string };
type CargoPackage = { name: string; version: string; id: string; manifest_path: string };
type CargoMetadata = { packages: CargoPackage[]; workspace_members: string[] };
type SelectedPackage = { name: string; version: string; manifestPath: string; relativeManifest: string };

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function runCargo(file: string, args: string[], cwd: string, timeoutMs: number): Promise<ProcessResult> {
  try {
    const result = await execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: "utf8" });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
      ...(failure.killed ? { timedOut: true } : {}),
      ...(failure.code === "ENOENT" ? { launchErrorCode: "ENOENT" } : {}),
    };
  }
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk: Buffer) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolvePromise);
  });
  return hash.digest("hex");
}

function timeoutOption(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw new Error("timeoutMs must be an integer between 1 and 600000");
  return timeout;
}

async function prepare(options: RustPackageOptions, runtime: RustPackageRuntime, deadline: number): Promise<{
  root: string;
  workspacePath: string;
  workspaceManifest: string;
  selected: SelectedPackage[];
}> {
  if (!Array.isArray(options.packages) || options.packages.length === 0 || options.packages.length > 64) throw new Error("packages must explicitly select 1 to 64 workspace crate names");
  let command: RustCommand;
  try { command = await createRustCommand("check", options.repositoryPath, { workspacePath: options.workspacePath, packages: options.packages }); }
  catch { throw new Error("repository, workspacePath, or package selection is invalid"); }
  const root = await realpath(options.repositoryPath);
  const workspaceManifest = command.args[2];
  if (!workspaceManifest) throw new Error("Cargo workspace manifest could not be resolved");
  const workspacePath = command.scope.workspacePath;
  const metadataResult = await runSelected(["metadata", "--format-version=1", "--no-deps", "--locked", "--manifest-path", workspaceManifest], root, deadline, runtime);
  if (metadataResult.exitCode !== 0) throw new Error("Cargo workspace metadata could not be inspected");
  let metadata: CargoMetadata;
  try { metadata = JSON.parse(metadataResult.stdout) as CargoMetadata; }
  catch { throw new Error("Cargo returned invalid workspace metadata"); }
  if (!metadata || !Array.isArray(metadata.packages) || !Array.isArray(metadata.workspace_members) || metadata.packages.some((pkg) =>
    !pkg || typeof pkg.name !== "string" || typeof pkg.version !== "string" || typeof pkg.id !== "string" || typeof pkg.manifest_path !== "string")) {
    throw new Error("Cargo returned unsupported workspace metadata");
  }
  const members = metadata.packages.filter((pkg) => metadata.workspace_members.includes(pkg.id));
  const selected: SelectedPackage[] = [];
  for (const name of options.packages) {
    const matches = members.filter((pkg) => pkg.name === name);
    if (matches.length !== 1) throw new Error(`Selected Cargo package '${name}' is not a unique workspace member`);
    const manifestPath = await realpath(matches[0]!.manifest_path);
    if (!within(root, manifestPath)) throw new Error("Cargo package manifest resolves outside the repository");
    selected.push({ name, version: matches[0]!.version, manifestPath, relativeManifest: relative(root, manifestPath).split(sep).join("/") });
  }
  return { root, workspacePath, workspaceManifest, selected };
}

async function runSelected(args: string[], cwd: string, deadline: number, runtime: RustPackageRuntime): Promise<ProcessResult> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Cargo package operation timed out");
  let raw: Awaited<ReturnType<NonNullable<RustPackageRuntime["run"]>>>;
  try { raw = await (runtime.run ?? runCargo)("cargo", args, cwd, remaining); }
  catch { throw new Error("Cargo package operation could not be executed"); }
  if (raw.timedOut) throw new Error("Cargo package operation timed out");
  if (raw.launchErrorCode) throw new Error("Cargo is not installed");
  if (raw.exitCode !== 0) throw new Error("Cargo package operation failed; raw output may contain private paths");
  return { ...raw, stdout: raw.stdout ?? "", stderr: raw.stderr ?? "" };
}

function safePackageFiles(output: string): string[] {
  const files = output.split(/\r?\n/u).filter((line) => line.length > 0).map((line) => line.replaceAll("\\", "/"));
  if (files.length === 0 || files.length > 100_000 || files.some((file) => isAbsolute(file) || /^[A-Za-z]:\//u.test(file) || file.startsWith("/") || file.split("/").some((part) => part === ".."))) {
    throw new Error("Cargo returned an invalid package file listing");
  }
  return [...new Set(files)].sort((left, right) => left.localeCompare(right));
}

/** Lists files Cargo includes for each explicitly selected workspace package without creating archives. */
export async function listRustPackageFiles(options: RustPackageOptions, runtime: RustPackageRuntime = {}): Promise<RustPackageListResult> {
  const deadline = Date.now() + timeoutOption(options.timeoutMs);
  const { root, workspacePath, workspaceManifest, selected } = await prepare(options, runtime, deadline);
  const packages: RustPackageListResult["packages"] = [];
  for (const pkg of selected) {
    const manifestSha256 = await fileSha256(pkg.manifestPath);
    const result = await runSelected(["package", "--list", "--locked", "--manifest-path", workspaceManifest, "--package", pkg.name, "--color", "never"], root, deadline, runtime);
    const currentDigest = await fileSha256(pkg.manifestPath);
    if (currentDigest !== manifestSha256) throw new Error("Cargo package manifest changed during file listing");
    packages.push({ name: pkg.name, version: pkg.version, manifestPath: pkg.relativeManifest, manifestSha256, files: safePackageFiles(result.stdout) });
  }
  return { workspacePath, packages };
}

/** Builds and verifies archives for selected crates; hashes are evidence, not publisher provenance. Archives use a temporary target directory and are removed after hashing. */
export async function verifyRustPackages(options: RustPackageOptions, runtime: RustPackageRuntime = {}): Promise<RustPackageVerificationResult> {
  const deadline = Date.now() + timeoutOption(options.timeoutMs);
  const { root, workspacePath, workspaceManifest, selected } = await prepare(options, runtime, deadline);
  const packages: RustPackageVerificationResult["packages"] = [];
  for (const pkg of selected) {
    const manifestSha256 = await fileSha256(pkg.manifestPath);
    const temp = await mkdtemp(join(tmpdir(), "metafac-cargo-package-"));
    const targetDir = join(temp, "target");
    try {
      await runSelected(["package", "--locked", "--manifest-path", workspaceManifest, "--package", pkg.name, "--target-dir", targetDir], root, deadline, runtime);
      const currentDigest = await fileSha256(pkg.manifestPath);
      if (currentDigest !== manifestSha256) throw new Error("Cargo package manifest changed during verification");
      const archiveDirectory = join(targetDir, "package");
      const archives = (await readdir(archiveDirectory)).filter((file) => file.endsWith(".crate"));
      if (archives.length !== 1) throw new Error("Cargo did not produce exactly one package archive");
      const artifactPath = join(archiveDirectory, archives[0]!);
      if (!(await lstat(artifactPath)).isFile()) throw new Error("Cargo package archive is not a regular file");
      packages.push({
        name: pkg.name,
        version: pkg.version,
        manifestPath: pkg.relativeManifest,
        manifestSha256,
        artifactName: basename(artifactPath),
        artifactSha256: await fileSha256(artifactPath),
      });
    } finally { await rm(temp, { recursive: true, force: true }); }
  }
  return {
    workspacePath,
    packages,
    passed: true,
    provenance: "not-assessed",
    summary: `Cargo packaged and verified ${packages.length} selected workspace crate(s); artifacts were removed after digest calculation`,
  };
}
