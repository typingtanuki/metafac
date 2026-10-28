import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { initializeRepository } from "../src/cli/init.js";

const execFileAsync = promisify(execFile);
const skillSourcePath = join(process.cwd(), "agent", "skills", "metafac", "SKILL.md");
const authorSkillSourcePath = join(process.cwd(), "agent", "skills", "metafac-workflow-author", "SKILL.md");
const managedStart = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";

async function createGitRepository(): Promise<string> {
  const repositoryPath = await mkdtemp(join(tmpdir(), "metafac-init-"));
  await execFileAsync("git", ["init", "-q"], { cwd: repositoryPath });
  return repositoryPath;
}

test("init installs current skills and managed repository guidance without workflow configuration", async () => {
  const repositoryPath = await createGitRepository();
  const nestedDirectory = join(repositoryPath, "nested");
  const instructionsPath = join(repositoryPath, "AGENTS.md");
  const originalInstructions = "# Repository rules\nKeep existing guidance.\n";
  await mkdir(nestedDirectory);
  await writeFile(instructionsPath, originalInstructions);
  const dependencyInstalls: Array<[string, string]> = [];
  const installDependency = async (target: string, packagePath: string) => { dependencyInstalls.push([target, packagePath]); };

  try {
    const result = await initializeRepository({ cwd: nestedDirectory, installDependency });
    assert.equal(result.repositoryPath, repositoryPath);
    assert.deepEqual(result.skills, ["metafac", "metafac-workflow-author"]);
    assert.equal(result.dependencyInstalled, true);
    assert.deepEqual(dependencyInstalls, [[repositoryPath, resolve(process.cwd())]]);
    assert.equal(result.instructionsPath, instructionsPath);
    assert.equal(await readFile(join(repositoryPath, ".agents/skills/metafac/SKILL.md"), "utf8"), await readFile(skillSourcePath, "utf8"));
    assert.equal(await readFile(join(repositoryPath, ".agents/skills/metafac-workflow-author/SKILL.md"), "utf8"), await readFile(authorSkillSourcePath, "utf8"));

    const instructions = await readFile(instructionsPath, "utf8");
    assert.ok(instructions.startsWith(originalInstructions));
    assert.equal(instructions.split(managedStart).length - 1, 1);
    assert.match(instructions, /Run metafac prime to discover trusted plugin capabilities and schemas/);
    await assert.rejects(readFile(join(repositoryPath, ".metafac.json")), { code: "ENOENT" });

    await initializeRepository({ cwd: repositoryPath, installDependency });
    assert.equal(dependencyInstalls.length, 2);
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);
  } finally {
    await rm(repositoryPath, { recursive: true, force: true });
  }
});

test("init refuses to replace an existing registry dependency", async () => {
  const repositoryPath = await createGitRepository();
  const manifest = { name: "consumer", devDependencies: { metafac: "^0.1.0" } };
  await writeFile(join(repositoryPath, "package.json"), JSON.stringify(manifest));

  try {
    await assert.rejects(initializeRepository({ cwd: repositoryPath }), /refusing to replace it/);
    assert.deepEqual(JSON.parse(await readFile(join(repositoryPath, "package.json"), "utf8")), manifest);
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
