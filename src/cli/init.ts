import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { defaultTrustFilePath, readManagedPluginState } from "../plugins/state.js";

const execFileAsync = promisify(execFile);
const instructionStart = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";
const instructionEnd = "<!-- END METAFAC MANAGED INSTRUCTIONS -->";
const instructionBlock = `${instructionStart}\nUse the metafac skill for utility APIs and plugin safety guidance. Run \`pnpm --dir .metafac exec metafac prime\` to discover trusted plugin capabilities and schemas before selecting a plugin. Inspect exported types and contracts before use; plugin descriptions are not authorization policy. Keep workflow compositions in \`.metafac/\`.\n${instructionEnd}`;
const packageRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const packageSkillsPath = join(packageRoot, "agent", "skills");
const packageName = "metafac";
const metafacSkills = ["metafac", "metafac-workflow-author"];

export type AgentInstructionConvention = "codex" | "claude" | "cursor";
type InitOptions = {
  cwd?: string;
  repositoryRoot?: (cwd: string) => Promise<string>;
  installDependency?: (metafacDirectory: string, packagePath: string) => Promise<void>;
  agent?: AgentInstructionConvention;
};

async function pathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function installLocalDependency(
  metafacDirectory: string,
  packagePath: string,
  installDependency?: InitOptions["installDependency"],
): Promise<boolean> {
  const manifestPath = join(metafacDirectory, "package.json");
  const manifestValue: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!manifestValue || typeof manifestValue !== "object" || Array.isArray(manifestValue)) {
    throw new Error(`${manifestPath} must contain a package object`);
  }
  const manifest = manifestValue as Record<string, unknown>;

  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const dependencies = manifest[section];
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) continue;
    const specifier = (dependencies as Record<string, unknown>)[packageName];
    if (specifier === undefined) continue;
    if (typeof specifier === "string" && ["link:", "file:"].some((prefix) => specifier.startsWith(prefix))) {
      const linkedPath = resolve(metafacDirectory, specifier.slice(specifier.indexOf(":") + 1));
      if (linkedPath === packagePath && section === "devDependencies") return false;
    }
    throw new Error(`${packageName} is already declared as ${String(specifier)} in .metafac/${section}; refusing to replace it`);
  }

  if (installDependency) {
    await installDependency(metafacDirectory, packagePath);
    return true;
  }
  try {
    const packageSpecifier = `link:${relative(metafacDirectory, packagePath)}`;
    await execFileAsync("pnpm", ["--ignore-workspace", "add", "--save-dev", packageSpecifier], { cwd: metafacDirectory, windowsHide: true });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT") throw new Error("pnpm is required to install metafac under .metafac");
    throw new Error(`Could not install metafac under .metafac with pnpm: ${failure.stderr?.trim() || failure.message}`);
  }
  return true;
}

async function ensureProjectManifest(metafacDirectory: string): Promise<void> {
  const manifestPath = join(metafacDirectory, "package.json");
  if (await pathExists(manifestPath)) {
    const stats = await lstat(manifestPath);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to use non-file package manifest at ${manifestPath}`);
    const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error(`${manifestPath} must contain a package object`);
    return;
  }
  const manifest = { name: "metafac-agent-project", version: "1.0.0", private: true, type: "module", devDependencies: {} };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
}

async function ensureDirectory(path: string): Promise<void> {
  if (await pathExists(path)) {
    const stats = await lstat(path);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Refusing to write through non-directory path ${path}`);
  } else await mkdir(path);
}
async function ensureDirectoryTree(path: string): Promise<void> {
  if (await pathExists(path)) return ensureDirectory(path);
  const parent = dirname(path);
  if (parent !== path) await ensureDirectoryTree(parent);
  await ensureDirectory(path);
}

async function readInstalledSkillHash(path: string): Promise<string | undefined> {
  if (!await pathExists(path)) return undefined;
  const stats = await lstat(path);
  if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to read non-file skill metadata at ${path}`);
  let value: unknown;
  try { value = JSON.parse(await readFile(path, "utf8")); }
  catch { throw new Error(`Skill ownership metadata is invalid: ${path}`); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Skill ownership metadata is invalid: ${path}`);
  const metadata = value as Record<string, unknown>;
  if (metadata.version !== 1 || typeof metadata.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(metadata.sha256)) {
    throw new Error(`Skill ownership metadata is invalid: ${path}`);
  }
  return metadata.sha256;
}

async function replaceFile(path: string, contents: string): Promise<void> {
  const temporaryPath = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
    await rename(temporaryPath, path);
  } finally { await rm(temporaryPath, { force: true }); }
}

function consumerSkillContents(source: string): string {
  return source.replaceAll("../../../docs/", "../../../.metafac/node_modules/metafac/docs/");
}


async function installSkill(repositoryPath: string, skillName: string): Promise<void> {
  const destinationDirectory = join(repositoryPath, ".agents", "skills", skillName);
  const destination = join(destinationDirectory, "SKILL.md");
  const ownershipPath = join(destinationDirectory, ".metafac-skill.json");
  const contents = consumerSkillContents(await readFile(join(packageSkillsPath, skillName, "SKILL.md"), "utf8"));
  const contentHash = createHash("sha256").update(contents).digest("hex");
  await ensureDirectory(join(repositoryPath, ".agents"));
  await ensureDirectory(join(repositoryPath, ".agents", "skills"));
  await ensureDirectory(destinationDirectory);

  if (await pathExists(destination)) {
    const stats = await lstat(destination);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to replace non-file skill at ${destination}`);
    const installedContents = await readFile(destination, "utf8");
    if (installedContents !== contents) {
      const installedHash = await readInstalledSkillHash(ownershipPath);
      const actualHash = createHash("sha256").update(installedContents).digest("hex");
      if (installedHash !== actualHash) {
        throw new Error(`Existing skill differs from metafac's ${skillName} skill; preserve it and merge updates manually: ${destination}`);
      }
      await replaceFile(destination, contents);
    }
  } else {
    await writeFile(destination, contents, { encoding: "utf8", flag: "wx" });
  }

  const ownership = `${JSON.stringify({ version: 1, sha256: contentHash }, null, 2)}\n`;
  if (await pathExists(ownershipPath)) {
    const stats = await lstat(ownershipPath);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to replace non-file skill metadata at ${ownershipPath}`);
    await replaceFile(ownershipPath, ownership);
  } else await writeFile(ownershipPath, ownership, { encoding: "utf8", flag: "wx" });
}

function instructionCandidates(repositoryPath: string, agent: AgentInstructionConvention): string[] {
  if (agent === "codex") return [join(repositoryPath, "AGENTS.md"), join(repositoryPath, "agents.md")];
  if (agent === "claude") return [join(repositoryPath, "CLAUDE.md")];
  return [join(repositoryPath, ".cursor", "rules", "metafac.mdc")];
}

async function updateAgentInstructions(repositoryPath: string, agent: AgentInstructionConvention): Promise<string> {
  const candidates = instructionCandidates(repositoryPath, agent);
  const existing: { path: string; dev: number; ino: number }[] = [];
  for (const path of candidates) {
    if (!(await pathExists(path))) continue;
    const stats = await lstat(path);
    if (!existing.some((entry) => stats.ino !== 0 && entry.ino !== 0 && stats.dev === entry.dev && stats.ino === entry.ino)) {
      existing.push({ path, dev: stats.dev, ino: stats.ino });
    }
  }
  if (existing.length > 1) throw new Error("Multiple equivalent instruction files exist; choose one before running metafac init");
  const instructionsPath = existing[0]?.path ?? candidates[0]!;
  let contents = "";
  if (existing.length) {
    const stats = await lstat(instructionsPath);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to modify non-file instructions at ${instructionsPath}`);
    contents = await readFile(instructionsPath, "utf8");
  }

  const start = contents.indexOf(instructionStart);
  const end = contents.indexOf(instructionEnd);
  if (start !== -1 || end !== -1) {
    if (start === -1 || end < start) throw new Error(`Metafac instruction markers are incomplete in ${instructionsPath}`);
    if (contents.indexOf(instructionStart, start + instructionStart.length) !== -1 || contents.indexOf(instructionEnd, end + instructionEnd.length) !== -1) {
      throw new Error(`Multiple metafac instruction sections found in ${instructionsPath}`);
    }
    const managedBlock = contents.slice(start, end + instructionEnd.length);
    if (managedBlock !== instructionBlock) {
      await replaceFile(instructionsPath, contents.replace(managedBlock, instructionBlock));
    }
    return instructionsPath;
  }

  const separator = contents && !contents.endsWith("\n") ? "\n\n" : contents ? "\n" : "";
  await ensureDirectoryTree(dirname(instructionsPath));
  await writeFile(instructionsPath, `${contents}${separator}${instructionBlock}\n`, { encoding: "utf8", flag: existing.length ? "w" : "wx" });
  return instructionsPath;
}

export type AgentInstructionDrift = {
  agent: AgentInstructionConvention;
  path: string;
  status: "missing" | "current" | "drift";
  reason?: string;
};
async function inspectInstalledSkills(repositoryPath: string, agent: AgentInstructionConvention): Promise<AgentInstructionDrift | undefined> {
  for (const skillName of metafacSkills) {
    const destinationDirectory = join(repositoryPath, ".agents", "skills", skillName);
    const destination = join(destinationDirectory, "SKILL.md");
    const ownershipPath = join(destinationDirectory, ".metafac-skill.json");
    if (!await pathExists(destination)) {
      return { agent, path: destination, status: "missing", reason: "Managed Metafac skill is missing." };
    }
    const stats = await lstat(destination);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return { agent, path: destination, status: "drift", reason: "Managed skill path is not a regular file." };
    }
    const installed = await readFile(destination, "utf8");
    const expected = consumerSkillContents(await readFile(join(packageSkillsPath, skillName, "SKILL.md"), "utf8"));
    if (installed === expected) continue;
    let ownedHash: string | undefined;
    try {
      ownedHash = await readInstalledSkillHash(ownershipPath);
    } catch {
      return { agent, path: destination, status: "drift", reason: "Managed skill ownership metadata is invalid." };
    }
    const actualHash = createHash("sha256").update(installed).digest("hex");
    return {
      agent,
      path: destination,
      status: "drift",
      reason: ownedHash === actualHash
        ? "Managed skill differs from the packaged version."
        : "Managed skill has local edits; preserve it and merge updates manually.",
    };
  }
  return undefined;
}


export async function inspectAgentInstructionDrift(
  repositoryPath: string,
  agent: AgentInstructionConvention = "codex",
): Promise<AgentInstructionDrift> {
  const candidates = instructionCandidates(repositoryPath, agent);
  const existing = [];
  for (const path of candidates) {
    if (await pathExists(path)) existing.push(path);
  }
  const path = existing[0] ?? candidates[0]!;
  if (existing.length > 1) return { agent, path, status: "drift", reason: "Multiple equivalent instruction files exist." };
  if (existing.length === 0) return { agent, path, status: "missing", reason: "Instruction file is missing." };
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) return { agent, path, status: "drift", reason: "Instruction path is not a regular file." };
  const contents = await readFile(path, "utf8");
  const start = contents.indexOf(instructionStart);
  const end = contents.indexOf(instructionEnd);
  if (start === -1 || end < start) return { agent, path, status: "drift", reason: "Managed instruction markers are missing or incomplete." };
  if (contents.indexOf(instructionStart, start + instructionStart.length) !== -1 || contents.indexOf(instructionEnd, end + instructionEnd.length) !== -1) {
    return { agent, path, status: "drift", reason: "Multiple managed instruction blocks exist." };
  }
  const block = contents.slice(start, end + instructionEnd.length);
  if (block !== instructionBlock) {
    return { agent, path, status: "drift", reason: "Managed instruction content differs from the packaged version." };
  }
  const skillDrift = await inspectInstalledSkills(repositoryPath, agent);
  return skillDrift ?? { agent, path, status: "current" };
}

export async function findRepositoryRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { windowsHide: true });
    return stdout.trim();
  } catch {
    throw new Error("Run `metafac init` inside a Git repository");
  }
}

export async function initializeRepository(options: InitOptions = {}): Promise<{ repositoryPath: string; skills: string[]; instructionsPath: string; dependencyInstalled: boolean; agent: AgentInstructionConvention }> {
  const repositoryPath = await (options.repositoryRoot ?? findRepositoryRoot)(options.cwd ?? process.cwd());
  const agent = options.agent ?? "codex";
  await readManagedPluginState(repositoryPath, defaultTrustFilePath());
  const metafacDirectory = join(repositoryPath, ".metafac");
  await ensureDirectory(metafacDirectory);
  await ensureProjectManifest(metafacDirectory);
  const dependencyInstalled = await installLocalDependency(metafacDirectory, packageRoot, options.installDependency);
  for (const skill of metafacSkills) await installSkill(repositoryPath, skill);
  const instructionsPath = await updateAgentInstructions(repositoryPath, agent);
  return { repositoryPath, skills: [...metafacSkills], instructionsPath, dependencyInstalled, agent };
}
