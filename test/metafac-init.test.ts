import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { initializeRepository, inspectAgentInstructionDrift } from "../src/cli/init.js";

const execFileAsync = promisify(execFile);
const skillSourcePath = join(process.cwd(), "agent", "skills", "metafac", "SKILL.md");
const authorSkillSourcePath = join(process.cwd(), "agent", "skills", "metafac-workflow-author", "SKILL.md");
const managedStart = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";

async function createGitRepository(): Promise<string> {
  const repositoryPath = await mkdtemp(join(tmpdir(), "metafac-init-"));
  await execFileAsync("git", ["init", "-q"], { cwd: repositoryPath });
  return repositoryPath;
}

test("init installs Metafac under .metafac and leaves project package files untouched", async () => {
  const repositoryPath = await createGitRepository();
  const nestedDirectory = join(repositoryPath, "nested");
  const instructionsPath = join(repositoryPath, "AGENTS.md");
  const originalInstructions = "# Repository rules\nKeep existing guidance.\n";
  await mkdir(nestedDirectory);
  await writeFile(instructionsPath, originalInstructions);
  const dependencyInstalls: Array<[string, string]> = [];
  const installDependency = async (metafacDirectory: string, packagePath: string) => {
    dependencyInstalls.push([metafacDirectory, packagePath]);
    const manifestPath = join(metafacDirectory, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { devDependencies?: Record<string, string> };
    manifest.devDependencies = { ...manifest.devDependencies, metafac: `link:${relative(metafacDirectory, packagePath)}` };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  };
  try {
    const result = await initializeRepository({ cwd: nestedDirectory, installDependency });
    assert.equal(result.repositoryPath, repositoryPath);
    assert.deepEqual(result.skills, ["metafac", "metafac-workflow-author"]);
    assert.equal(result.dependencyInstalled, true);
    assert.deepEqual(dependencyInstalls, [[join(repositoryPath, ".metafac"), resolve(process.cwd())]]);
    assert.equal(result.instructionsPath, instructionsPath);
    const installedSkill = await readFile(join(repositoryPath, ".agents/skills/metafac/SKILL.md"), "utf8");
    assert.equal(installedSkill, (await readFile(skillSourcePath, "utf8")).replaceAll("../../../docs/", "../../../.metafac/node_modules/metafac/docs/"));
    assert.equal(await readFile(join(repositoryPath, ".agents/skills/metafac-workflow-author/SKILL.md"), "utf8"), (await readFile(authorSkillSourcePath, "utf8")).replaceAll("../../../docs/", "../../../.metafac/node_modules/metafac/docs/"));
    assert.equal(JSON.parse(await readFile(join(repositoryPath, ".metafac/package.json"), "utf8")).private, true);
    assert.equal(JSON.parse(await readFile(join(repositoryPath, ".metafac/package.json"), "utf8")).type, "module");
    await assert.rejects(readFile(join(repositoryPath, "package.json")), { code: "ENOENT" });
    await assert.rejects(readFile(join(repositoryPath, ".metafac/pipeline.ts")), { code: "ENOENT" });
    const instructions = await readFile(instructionsPath, "utf8");
    assert.ok(instructions.startsWith(originalInstructions));
    assert.equal(instructions.split(managedStart).length - 1, 1);
    assert.match(instructions, /pnpm --dir \.metafac exec metafac prime/u);
    const secondResult = await initializeRepository({ cwd: repositoryPath, installDependency });
    assert.equal(secondResult.dependencyInstalled, false);
    assert.equal(dependencyInstalls.length, 1);
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("init check reports skill drift without modifying installed guidance", async () => {
  const repositoryPath = await createGitRepository();
  const installDependency = async () => {};
  const skillPath = join(repositoryPath, ".agents/skills/metafac/SKILL.md");
  const instructionsPath = join(repositoryPath, "AGENTS.md");
  try {
    await initializeRepository({ cwd: repositoryPath, installDependency });
    const instructions = await readFile(instructionsPath, "utf8");
    assert.equal((await inspectAgentInstructionDrift(repositoryPath)).status, "current");

    const installedSkill = await readFile(skillPath, "utf8");
    const editedSkill = `${installedSkill}\nUser addition.\n`;
    await writeFile(skillPath, editedSkill);
    const edited = await inspectAgentInstructionDrift(repositoryPath);
    assert.equal(edited.status, "drift");
    assert.equal(edited.path, skillPath);
    assert.match(edited.reason ?? "", /local edits/u);
    assert.equal(await readFile(skillPath, "utf8"), editedSkill);
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);

    await rm(skillPath);
    const missing = await inspectAgentInstructionDrift(repositoryPath);
    assert.equal(missing.status, "missing");
    assert.equal(missing.path, skillPath);
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("init leaves an existing project package manifest and lockfile unchanged", async () => {
  const repositoryPath = await createGitRepository();
  const manifestContents = `${JSON.stringify({ name: "consumer", devDependencies: { metafac: "^0.1.0" } })}\n`;
  const lockContents = "project lockfile sentinel\n";
  await writeFile(join(repositoryPath, "package.json"), manifestContents);
  await writeFile(join(repositoryPath, "pnpm-lock.yaml"), lockContents);
  const installDependency = async (metafacDirectory: string) => {
    const manifestPath = join(metafacDirectory, "package.json");
    const localManifest = JSON.parse(await readFile(manifestPath, "utf8")) as { devDependencies?: Record<string, string> };
    localManifest.devDependencies = { metafac: "link:../metafac" };
    await writeFile(manifestPath, JSON.stringify(localManifest));
  };
  try {
    await initializeRepository({ cwd: repositoryPath, installDependency });
    assert.equal(await readFile(join(repositoryPath, "package.json"), "utf8"), manifestContents);
    assert.equal(await readFile(join(repositoryPath, "pnpm-lock.yaml"), "utf8"), lockContents);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("default init installs Metafac locally without changing root package files", async () => {
  const repositoryPath = await createGitRepository();
  const manifestContents = `${JSON.stringify({ name: "consumer", private: true })}\n`;
  const lockContents = "root lockfile sentinel\n";
  await writeFile(join(repositoryPath, "package.json"), manifestContents);
  await writeFile(join(repositoryPath, "pnpm-lock.yaml"), lockContents);
  try {
    const result = await initializeRepository({ cwd: repositoryPath });
    const localManifest = JSON.parse(await readFile(join(repositoryPath, ".metafac/package.json"), "utf8")) as { devDependencies?: Record<string, string> };
    assert.equal(result.dependencyInstalled, true);
    assert.equal(localManifest.devDependencies?.metafac, `link:${relative(join(repositoryPath, ".metafac"), resolve(process.cwd()))}`);
    assert.equal((await lstat(join(repositoryPath, ".metafac/node_modules/metafac"))).isSymbolicLink(), true);
    assert.equal(await readFile(join(repositoryPath, "package.json"), "utf8"), manifestContents);
    assert.equal(await readFile(join(repositoryPath, "pnpm-lock.yaml"), "utf8"), lockContents);
    const localManifestContents = await readFile(join(repositoryPath, ".metafac/package.json"), "utf8");
    const localLockfileContents = await readFile(join(repositoryPath, ".metafac/pnpm-lock.yaml"), "utf8");
    const secondResult = await initializeRepository({ cwd: repositoryPath });
    assert.equal(secondResult.dependencyInstalled, false);
    assert.equal(await readFile(join(repositoryPath, ".metafac/package.json"), "utf8"), localManifestContents);
    assert.equal(await readFile(join(repositoryPath, ".metafac/pnpm-lock.yaml"), "utf8"), localLockfileContents);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("init preserves edited skills rather than overwriting user content", async () => {
  const repositoryPath = await createGitRepository();
  const skillPath = join(repositoryPath, ".agents/skills/metafac/SKILL.md");
  const editedContent = "User-owned skill content\n";
  await mkdir(join(repositoryPath, ".agents/skills/metafac"), { recursive: true });
  await writeFile(skillPath, editedContent);
  try {
    await assert.rejects(initializeRepository({ cwd: repositoryPath, installDependency: async () => {} }), /preserve it and merge updates manually/);
    assert.equal(await readFile(skillPath, "utf8"), editedContent);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("init requires a Git repository", async () => {
  const directory = await mkdtemp(join(tmpdir(), "metafac-not-a-repo-"));
  try {
    await assert.rejects(initializeRepository({ cwd: directory }), /Run `metafac init` inside a Git repository/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("init targets Claude and Cursor files idempotently and reports managed-block drift", async () => {
  const repositoryPath = await createGitRepository();
  const claudePath = join(repositoryPath, "CLAUDE.md");
  const cursorPath = join(repositoryPath, ".cursor", "rules", "metafac.mdc");
  await writeFile(claudePath, "# Claude project instructions\nPreserve this text.\n");
  const installDependency = async () => {};
  try {
    const claude = await initializeRepository({ repositoryRoot: async () => repositoryPath, agent: "claude", installDependency });
    assert.equal(claude.instructionsPath, claudePath);
    assert.match(await readFile(claudePath, "utf8"), /Preserve this text/u);
    const firstClaudeContents = await readFile(claudePath, "utf8");
    await initializeRepository({ repositoryRoot: async () => repositoryPath, agent: "claude", installDependency });
    assert.equal(await readFile(claudePath, "utf8"), firstClaudeContents);
    assert.equal((await inspectAgentInstructionDrift(repositoryPath, "claude")).status, "current");
    const cursor = await initializeRepository({ repositoryRoot: async () => repositoryPath, agent: "cursor", installDependency });
    assert.equal(cursor.instructionsPath, cursorPath);
    assert.equal((await inspectAgentInstructionDrift(repositoryPath, "cursor")).status, "current");
    const cursorContents = await readFile(cursorPath, "utf8");
    await writeFile(cursorPath, cursorContents.replace("Inspect exported types", "Edited managed content"));
    const drift = await inspectAgentInstructionDrift(repositoryPath, "cursor");
    assert.equal(drift.status, "drift");
    assert.match(drift.reason ?? "", /differs/u);
    await initializeRepository({ repositoryRoot: async () => repositoryPath, agent: "cursor", installDependency });
    assert.match(await readFile(cursorPath, "utf8"), /Inspect exported types/u);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});
