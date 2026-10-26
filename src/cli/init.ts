import { execFile } from "node:child_process";
import { readFile, lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const instructionStart = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";
const instructionEnd = "<!-- END METAFAC MANAGED INSTRUCTIONS -->";
const instructionBlock = `${instructionStart}\nUse the metafac skill when composing custom workflows. Run metafac prime to inspect the available workflow patterns, steps, and utilities before writing TypeScript. Reuse existing exports, then validate the workflow using the repository's checks.\n${instructionEnd}`;
const packageSkillsPath = fileURLToPath(new URL("../../agent/skills", import.meta.url));
const metafacSkills = ["metafac"];

type InitOptions = {
  cwd?: string;
  repositoryRoot?: (cwd: string) => Promise<string>;
};

async function pathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function ensureDirectory(path: string): Promise<void> {
  if (await pathExists(path)) {
    const stats = await lstat(path);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Refusing to write through non-directory path ${path}`);
  } else await mkdir(path);
}

async function installSkill(repositoryPath: string, skillName: string): Promise<void> {
  const source = join(packageSkillsPath, skillName, "SKILL.md");
  const destinationDirectory = join(repositoryPath, ".agents", "skills", skillName);
  const destination = join(destinationDirectory, "SKILL.md");
  const contents = await readFile(source, "utf8");
  await ensureDirectory(join(repositoryPath, ".agents"));
  await ensureDirectory(join(repositoryPath, ".agents", "skills"));
  await ensureDirectory(destinationDirectory);
  if (await pathExists(destination)) {
    const stats = await lstat(destination);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error(`Refusing to replace non-file skill at ${destination}`);
    if (await readFile(destination, "utf8") !== contents) {
      throw new Error(`Existing skill differs from metafac's ${skillName} skill; preserve it and merge updates manually: ${destination}`);
    }
    return;
  }
  await writeFile(destination, contents, { encoding: "utf8", flag: "wx" });
}

async function updateAgentInstructions(repositoryPath: string): Promise<string> {
  const candidates = [join(repositoryPath, "AGENTS.md"), join(repositoryPath, "agents.md")];
  const existing = [] as string[];
  for (const path of candidates) if (await pathExists(path)) existing.push(path);
  if (existing.length > 1) throw new Error("Both AGENTS.md and agents.md exist; choose one before running metafac init");
  const instructionsPath = existing[0] ?? candidates[0]!;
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
    if (managedBlock !== instructionBlock) throw new Error(`Metafac instructions were modified; preserve and merge them manually: ${instructionsPath}`);
    return instructionsPath;
  }

  const separator = contents && !contents.endsWith("\n") ? "\n\n" : contents ? "\n" : "";
  await writeFile(instructionsPath, `${contents}${separator}${instructionBlock}\n`, { encoding: "utf8", flag: existing.length ? "w" : "wx" });
  return instructionsPath;
}

export async function findRepositoryRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { windowsHide: true });
    return stdout.trim();
  } catch {
    throw new Error("Run `metafac init` inside a Git repository");
  }
}

export async function initializeRepository(options: InitOptions = {}): Promise<{ repositoryPath: string; skills: string[]; instructionsPath: string }> {
  const repositoryPath = await (options.repositoryRoot ?? findRepositoryRoot)(options.cwd ?? process.cwd());
  for (const skill of metafacSkills) await installSkill(repositoryPath, skill);
  const instructionsPath = await updateAgentInstructions(repositoryPath);
  return { repositoryPath, skills: [...metafacSkills], instructionsPath };
}
