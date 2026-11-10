import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "./types.js";
import type { MetafacPackageMetadata, PluginEffect } from "./types.js";
import { validateCanonicalPackageName, validateStablePluginVersion } from "./spec.js";

const STATE_DIRECTORY = join(".metafac", "plugins");
const LEGACY_STATE_DIRECTORY = ".metafac";
const MANAGED_PACKAGE_NAME = "metafac-plugin-set";
const MAX_STATE_FILE_BYTES = 16 * 1024 * 1024;
const SRI_SHA512 = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;
const MANAGED_FILES = ["package.json", "package-lock.json", "node_modules"] as const;

type NpmPackageLock = {
  lockfileVersion?: number;
  packages?: Record<string, { version?: string; integrity?: string }>;
};

type PluginSetManifest = {
  name: string;
  version: string;
  private: true;
  dependencies: Record<string, string>;
};

export type PluginTrustGrant = { packageName: string; version: string; integrity: string };

export type InstalledPlugin = {
  packageName: string;
  version: string;
  integrity: string;
  apiVersion: number;
  compatible: boolean;
  effects: readonly string[];
  credentials: readonly string[];
  requiredTools: readonly string[];
  packageDirectory: string;
  trusted: boolean;
};

export type ManagedPluginState = {
  stateDirectory: string;
  dependencies: Record<string, string>;
  lockfile: NpmPackageLock;
  plugins: InstalledPlugin[];
};

export function defaultTrustFilePath(environment: NodeJS.ProcessEnv = process.env, homeDirectory = homedir()): string {
  const configured = environment.XDG_CONFIG_HOME;
  const configDirectory = configured && isAbsolute(configured) ? configured : join(homeDirectory, ".config");
  return join(configDirectory, "metafac", "trust.json");
}

export async function readTrustGrants(filePath: string): Promise<PluginTrustGrant[]> {
  const value = await readJsonFile(filePath, MAX_STATE_FILE_BYTES, true);
  if (value === undefined) return [];
  const document = asRecord(value, "Metafac trust file");
  if (document.version !== 1 || !Array.isArray(document.grants)) throw new Error("Metafac trust file has an unsupported or malformed format");
  const grants = document.grants.map((item, index) => validateTrustGrant(item, index));
  const keys = grants.map(trustKey);
  if (new Set(keys).size !== keys.length) throw new Error("Metafac trust file contains duplicate grants");
  return grants;
}

export async function addTrustGrants(filePath: string, additions: readonly PluginTrustGrant[]): Promise<void> {
  const existing = await readTrustGrants(filePath);
  const grants = new Map(existing.map((grant) => [trustKey(grant), grant]));
  for (const grant of additions) {
    validateTrustGrant(grant, 0);
    grants.set(trustKey(grant), grant);
  }
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const existingStat = await lstatIfExists(filePath);
  if (existingStat?.isSymbolicLink()) throw new Error("Metafac trust file must not be a symbolic link");
  const temporaryPath = join(directory, `.trust-${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, `${JSON.stringify({ version: 1, grants: [...grants.values()] }, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export async function readManagedPluginState(projectDirectory: string, trustFilePath: string): Promise<ManagedPluginState | undefined> {
  const projectRoot = await realpathDirectory(projectDirectory, "Project directory");
  const stateDirectory = join(projectRoot, STATE_DIRECTORY);
  await migrateLegacyPluginState(projectRoot, stateDirectory, trustFilePath);
  return readManagedPluginStateAt(projectRoot, stateDirectory, trustFilePath);
}

async function readManagedPluginStateAt(
  projectRoot: string,
  stateDirectory: string,
  trustFilePath?: string,
): Promise<ManagedPluginState | undefined> {
  const stateStat = await lstatIfExists(stateDirectory);
  if (!stateStat) return undefined;
  if (!stateStat.isDirectory() || stateStat.isSymbolicLink()) throw new Error("Project .metafac/plugins state path must be a real directory");

  const manifestPath = join(stateDirectory, "package.json");
  const lockPath = join(stateDirectory, "package-lock.json");
  const nodeModulesPath = join(stateDirectory, "node_modules");
  const [manifestValue, lockValue, nodeModulesStat] = await Promise.all([
    readJsonFile(manifestPath, MAX_STATE_FILE_BYTES, true),
    readJsonFile(lockPath, MAX_STATE_FILE_BYTES, true),
    lstatIfExists(nodeModulesPath),
  ]);
  if (manifestValue === undefined && lockValue === undefined && !nodeModulesStat) return undefined;
  if (manifestValue === undefined || lockValue === undefined) throw new Error("Metafac plugin manifest and lockfile are incomplete; restore both before continuing");
  if (nodeModulesStat && (!nodeModulesStat.isDirectory() || nodeModulesStat.isSymbolicLink())) throw new Error("Metafac plugin node_modules must be a real directory");

  const manifest = validateManagedManifest(manifestValue);
  const lockfile = asRecord(lockValue, "Metafac plugin package lock") as NpmPackageLock;
  if (!Number.isInteger(lockfile.lockfileVersion) || !lockfile.packages || typeof lockfile.packages !== "object") {
    throw new Error("Metafac plugin package lock is malformed or unsupported");
  }
  const trust = trustFilePath ? await readTrustGrants(trustFilePath) : [];
  if (Object.keys(manifest.dependencies).length > 0 && !nodeModulesStat) throw new Error("Metafac plugin packages are missing from node_modules; run metafac install again");
  const plugins: InstalledPlugin[] = [];
  for (const [packageName, version] of Object.entries(manifest.dependencies)) {
    validateCanonicalPackageName(packageName);
    validateStablePluginVersion(version);
    const lockEntry = lockfile.packages[`node_modules/${packageName}`];
    if (!lockEntry || lockEntry.version !== version || !isSha512Integrity(lockEntry.integrity)) {
      throw new Error(`Metafac plugin lockfile does not pin ${packageName}@${version} with a SHA-512 integrity`);
    }
    const packageDirectory = join(stateDirectory, "node_modules", ...packageName.split("/"));
    const packageManifest = validateInstalledPluginManifest(await readJsonFile(join(packageDirectory, "package.json"), MAX_STATE_FILE_BYTES, false), packageName, version);
    const metadata = packageManifest.metafac;
    plugins.push({
      packageName,
      version,
      integrity: lockEntry.integrity!,
      apiVersion: metadata.apiVersion,
      compatible: SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.includes(metadata.apiVersion as (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number]),
      effects: metadata.effects,
      credentials: metadata.credentials,
      requiredTools: metadata.requiredTools,
      packageDirectory,
      trusted: hasTrustGrant(trust, { packageName, version, integrity: lockEntry.integrity! }),
    });
  }
  return { stateDirectory, dependencies: manifest.dependencies, lockfile, plugins };
}

async function migrateLegacyPluginState(projectRoot: string, stateDirectory: string, trustFilePath?: string): Promise<void> {
  const legacyDirectory = join(projectRoot, LEGACY_STATE_DIRECTORY);
  const legacyManifest = await readJsonFile(join(legacyDirectory, "package.json"), MAX_STATE_FILE_BYTES, true);
  if (!legacyManifest || typeof legacyManifest !== "object" || Array.isArray(legacyManifest) ||
      (legacyManifest as Record<string, unknown>).name !== MANAGED_PACKAGE_NAME) return;

  await readManagedPluginStateAt(projectRoot, legacyDirectory, trustFilePath);
  if (await lstatIfExists(stateDirectory)) throw new Error("Both legacy and current Metafac plugin state exist; resolve .metafac/plugins before continuing");

  const metafacStat = await lstatIfExists(legacyDirectory);
  if (metafacStat?.isSymbolicLink() || !metafacStat?.isDirectory()) throw new Error("Project .metafac path must be a real directory");
  await mkdir(stateDirectory, { mode: 0o700 });
  const moved: string[] = [];
  try {
    for (const name of MANAGED_FILES) {
      const source = join(legacyDirectory, name);
      const sourceStat = await lstatIfExists(source);
      if (!sourceStat) continue;
      if (sourceStat.isSymbolicLink()) throw new Error(`Legacy Metafac-managed ${name} must not be a symbolic link`);
      await rename(source, join(stateDirectory, name));
      moved.push(name);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const name of moved.reverse()) {
      try { await rename(join(stateDirectory, name), join(legacyDirectory, name)); }
      catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    if (!rollbackErrors.length) await rm(stateDirectory, { recursive: true, force: true });
    if (rollbackErrors.length) throw new Error("Metafac plugin state migration failed and rollback was incomplete", { cause: new AggregateError([error, ...rollbackErrors]) });
    throw new Error("Metafac plugin state migration failed; the previous state was restored", { cause: error });
  }
}

export async function stageManagedPluginState(
  projectDirectory: string,
  dependencies: Record<string, string>,
  runNpm: (args: string[], cwd: string) => Promise<{ stdout: string }>,
): Promise<{ stateDirectory: string; stageDirectory: string; plugins: InstalledPlugin[] }> {
  const projectRoot = await realpathDirectory(projectDirectory, "Project directory");
  const stateDirectory = join(projectRoot, STATE_DIRECTORY);
  await migrateLegacyPluginState(projectRoot, stateDirectory);
  await ensureManagedDirectory(stateDirectory);
  const current = await readManagedPluginStateAt(projectRoot, stateDirectory);
  const stageDirectory = await mkdtemp(join(stateDirectory, ".metafac-stage-"));
  try {
    const packageManifest: PluginSetManifest = { name: MANAGED_PACKAGE_NAME, version: "1.0.0", private: true, dependencies };
    await writeFile(join(stageDirectory, "package.json"), `${JSON.stringify(packageManifest, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    if (current) await copyFile(join(stateDirectory, "package-lock.json"), join(stageDirectory, "package-lock.json"));
    await runNpm(["install", "--prefix", stageDirectory, "--ignore-scripts", "--no-audit", "--no-fund"], projectRoot);
    const stageState = await readManagedPluginStateFromDirectory(stageDirectory);
    verifyRequestedDependencies(stageState, dependencies);
    return { stateDirectory, stageDirectory, plugins: stageState.plugins };
  } catch (error) {
    await rm(stageDirectory, { recursive: true, force: true });
    throw error;
  }
}

export async function commitManagedPluginState(stateDirectory: string, stageDirectory?: string): Promise<void> {
  const backupDirectory = await mkdtemp(join(stateDirectory, ".metafac-backup-"));
  const backedUp: string[] = [];
  const installed: string[] = [];
  let preserveBackup = false;
  try {
    for (const name of MANAGED_FILES) {
      const source = join(stateDirectory, name);
      const sourceStat = await lstatIfExists(source);
      if (!sourceStat) continue;
      if (sourceStat.isSymbolicLink()) throw new Error(`Metafac-managed ${name} must not be a symbolic link`);
      await rename(source, join(backupDirectory, name));
      backedUp.push(name);
    }
    if (stageDirectory) {
      for (const name of MANAGED_FILES) {
        const staged = join(stageDirectory, name);
        if (!(await lstatIfExists(staged))) throw new Error(`Staged plugin state is missing ${name}`);
        await rename(staged, join(stateDirectory, name));
        installed.push(name);
      }
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const name of installed.reverse()) {
      try { await rm(join(stateDirectory, name), { recursive: true, force: true }); }
      catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    for (const name of backedUp.reverse()) {
      try { await rename(join(backupDirectory, name), join(stateDirectory, name)); }
      catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    if (rollbackErrors.length) {
      preserveBackup = true;
      throw new AggregateError([error, ...rollbackErrors], `Plugin state update failed; recovery files remain at ${backupDirectory}`);
    }
    throw new Error("Plugin state update failed; the previous managed state was restored", { cause: error });
  } finally {
    if (stageDirectory) await rm(stageDirectory, { recursive: true, force: true });
    if (!preserveBackup) await rm(backupDirectory, { recursive: true, force: true });
    await removeDirectoryIfEmpty(stateDirectory);
  }
}

export function hasTrustGrant(grants: readonly PluginTrustGrant[], candidate: PluginTrustGrant): boolean {
  const key = trustKey(candidate);
  return grants.some((grant) => trustKey(grant) === key);
}

export function isSha512Integrity(value: unknown): value is string {
  return typeof value === "string" && value.split(/\s+/u).some((part) => SRI_SHA512.test(part));
}

async function readManagedPluginStateFromDirectory(directory: string): Promise<ManagedPluginState> {
  const manifestValue = await readJsonFile(join(directory, "package.json"), MAX_STATE_FILE_BYTES, false);
  const lockValue = await readJsonFile(join(directory, "package-lock.json"), MAX_STATE_FILE_BYTES, false);
  const manifest = validateManagedManifest(manifestValue);
  const lockfile = asRecord(lockValue, "Staged npm package lock") as NpmPackageLock;
  if (!Number.isInteger(lockfile.lockfileVersion) || !lockfile.packages) throw new Error("Staged npm package lock is malformed");
  const plugins: InstalledPlugin[] = [];
  for (const [packageName, version] of Object.entries(manifest.dependencies)) {
    const lockEntry = lockfile.packages[`node_modules/${packageName}`];
    if (!lockEntry || lockEntry.version !== version || !isSha512Integrity(lockEntry.integrity)) throw new Error(`Staged lockfile did not pin ${packageName}@${version} with SHA-512 integrity`);
    const packageDirectory = join(directory, "node_modules", ...packageName.split("/"));
    const packageManifest = validateInstalledPluginManifest(await readJsonFile(join(packageDirectory, "package.json"), MAX_STATE_FILE_BYTES, false), packageName, version);
    plugins.push({
      packageName,
      version,
      integrity: lockEntry.integrity!,
      apiVersion: packageManifest.metafac.apiVersion,
      compatible: SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.includes(packageManifest.metafac.apiVersion as (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number]),
      effects: packageManifest.metafac.effects,
      credentials: packageManifest.metafac.credentials,
      requiredTools: packageManifest.metafac.requiredTools,
      packageDirectory,
      trusted: false,
    });
  }
  return { stateDirectory: directory, dependencies: manifest.dependencies, lockfile, plugins };
}

function verifyRequestedDependencies(state: ManagedPluginState, expected: Record<string, string>): void {
  if (JSON.stringify(Object.entries(state.dependencies).sort()) !== JSON.stringify(Object.entries(expected).sort())) {
    throw new Error("npm changed the requested exact plugin dependency set");
  }
}

async function ensureManagedDirectory(stateDirectory: string): Promise<void> {
  const projectRoot = await realpathDirectory(dirname(dirname(stateDirectory)), "Project directory");
  const directories = [dirname(stateDirectory), stateDirectory];
  for (const directory of directories) {
    const existing = await lstatIfExists(directory);
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
      throw new Error(`Project ${relative(projectRoot, directory)} path must be a real directory`);
    }
    if (!existing) await mkdir(directory, { mode: 0o700 });
    const resolved = await realpath(directory);
    const rel = relative(projectRoot, resolved);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error("Metafac plugin state path must remain inside the project directory");
    }
  }
}


function validateManagedManifest(value: unknown): PluginSetManifest {
  const manifest = asRecord(value, "Metafac plugin manifest");
  if (manifest.name !== MANAGED_PACKAGE_NAME || manifest.version !== "1.0.0" || manifest.private !== true) {
    throw new Error(".metafac/plugins/package.json is not a Metafac-managed plugin manifest; refusing to overwrite unrelated state");
  }
  const dependencies = asRecord(manifest.dependencies, "Metafac plugin dependencies");
  const validatedDependencies: Record<string, string> = {};
  for (const [name, version] of Object.entries(dependencies)) {
    validateCanonicalPackageName(name);
    if (typeof version !== "string") throw new Error(`Metafac plugin version for ${name} must be a string`);
    validateStablePluginVersion(version);
    validatedDependencies[name] = version;
  }
  return { name: MANAGED_PACKAGE_NAME, version: "1.0.0", private: true, dependencies: validatedDependencies };
}

function validateInstalledPluginManifest(value: unknown, expectedName: string, expectedVersion: string): { metafac: MetafacPackageMetadata } {
  const manifest = asRecord(value, `Installed package ${expectedName} package.json`);
  if (manifest.name !== expectedName || manifest.version !== expectedVersion) throw new Error(`Installed package metadata does not match ${expectedName}@${expectedVersion}`);
  const metadata = asRecord(manifest.metafac, `${expectedName} metafac metadata`);
  if (!Number.isInteger(metadata.apiVersion)) throw new Error(`Installed package ${expectedName} has an invalid API version`);
  const effects = effectArray(metadata.effects, `${expectedName} effects`);
  const credentials = stringArray(metadata.credentials, `${expectedName} credentials`);
  const requiredTools = stringArray(metadata.requiredTools, `${expectedName} required tools`);
  if (typeof metadata.entrypoint !== "string" || !metadata.entrypoint.trim()) throw new Error(`Installed package ${expectedName} has an invalid entrypoint`);
  return { metafac: { apiVersion: metadata.apiVersion as number, entrypoint: metadata.entrypoint, effects, credentials, requiredTools } };
}

function validateTrustGrant(value: unknown, index: number): PluginTrustGrant {
  const grant = asRecord(value, `Metafac trust grant ${index}`);
  const packageName = grant.packageName;
  const version = grant.version;
  const integrity = grant.integrity;
  if (typeof packageName !== "string") throw new Error(`Metafac trust grant ${index} has an invalid package name`);
  validateCanonicalPackageName(packageName);
  if (typeof version !== "string") throw new Error(`Metafac trust grant ${index} has an invalid version`);
  validateStablePluginVersion(version);
  if (!isSha512Integrity(integrity)) throw new Error(`Metafac trust grant ${index} has an invalid integrity`);
  return { packageName, version, integrity };
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`Installed package ${label} must be an array of non-empty strings`);
  const values = value as unknown[];
  if (values.some((item) => typeof item !== "string" || !item.trim())) throw new Error(`Installed package ${label} must be an array of non-empty strings`);
  if (new Set(values).size !== values.length) throw new Error(`Installed package ${label} must not contain duplicates`);
  return values as string[];
}

function effectArray(value: unknown, label: string): PluginEffect[] {
  const values = stringArray(value, label);
  const supported = new Set<PluginEffect>(["read-only", "local-execution", "local-write", "network-read", "remote-write", "operation-dependent"]);
  if (values.some((effect) => !supported.has(effect as PluginEffect))) throw new Error(`Installed package ${label} contains an unsupported effect`);
  return values as PluginEffect[];
}

function trustKey(grant: PluginTrustGrant): string {
  return `${grant.packageName}\u0000${grant.version}\u0000${grant.integrity}`;
}

async function realpathDirectory(path: string, label: string): Promise<string> {
  const resolved = await realpath(resolve(path)).catch((error) => { throw new Error(`${label} does not exist: ${path}`, { cause: error }); });
  if (!(await stat(resolved)).isDirectory()) throw new Error(`${label} is not a directory: ${path}`);
  return resolved;
}

async function readJsonFile(filePath: string, maxBytes: number, missingAllowed: boolean): Promise<unknown | undefined> {
  const info = await lstatIfExists(filePath);
  if (!info) {
    if (missingAllowed) return undefined;
    throw new Error(`Required plugin state file is missing: ${filePath}`);
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw new Error(`Plugin state file is not a regular file or exceeds ${maxBytes} bytes: ${filePath}`);
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Plugin state file is invalid JSON: ${filePath}`, { cause: error });
    throw error;
  }
}

async function lstatIfExists(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}


async function removeDirectoryIfEmpty(path: string): Promise<void> {
  try { await rmdir(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY" && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
