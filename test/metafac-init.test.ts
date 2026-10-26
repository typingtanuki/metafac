import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { METAFAC_CONFIG_FILE, parseMetafacConfig, readMetafacConfig } from "../src/cli/config.js";
import { initializeRepository } from "../src/cli/init.js";
import { availableWorkflows } from "../src/workflow/catalog.js";

const execFileAsync = promisify(execFile);
async function gitProject() {
  const root = await mkdtemp(join(tmpdir(), "metafac-init-"));
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  return root;
}

const skillSourcePath = join(process.cwd(), "agent", "skills", "metafac", "SKILL.md");
const managedStart = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";

test("init installs agent guidance non-interactively at the Git root and is repeatable", async () => {
  const root = await gitProject();
  const nested = join(root, "nested");
  const skillPath = join(root, ".agents", "skills", "metafac", "SKILL.md");
  const instructionsPath = join(root, "AGENTS.md");
  const originalInstructions = "# Repository rules\nKeep existing guidance.\n";
  await mkdir(nested);
  await writeFile(instructionsPath, originalInstructions);
  const dependencyInstalls: Array<[string, string]> = [];
  const installDependency = async (repositoryPath: string, packagePath: string) => { dependencyInstalls.push([repositoryPath, packagePath]); };
  try {
    const result = await initializeRepository({ cwd: nested, installDependency });
    assert.equal(result.repositoryPath, root);
    assert.deepEqual(result.skills, ["metafac", "metafac-workflow-author"]);
    assert.equal(result.dependencyInstalled, true);
    assert.deepEqual(dependencyInstalls, [[root, resolve(process.cwd())]]);
    assert.equal(result.instructionsPath, instructionsPath);
    assert.equal(await readFile(skillPath, "utf8"), await readFile(skillSourcePath, "utf8"));
    const authorSkillPath = join(root, ".agents", "skills", "metafac-workflow-author", "SKILL.md");
    assert.equal(await readFile(authorSkillPath, "utf8"), await readFile(join(process.cwd(), "agent", "skills", "metafac-workflow-author", "SKILL.md"), "utf8"));
    const instructions = await readFile(instructionsPath, "utf8");
    assert.ok(instructions.startsWith(originalInstructions));
    assert.equal(instructions.split(managedStart).length - 1, 1);
    await assert.rejects(readFile(join(root, METAFAC_CONFIG_FILE)), { code: "ENOENT" });

    await initializeRepository({ cwd: root, installDependency });
    assert.equal(dependencyInstalls.length, 2);
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init installs the current checkout as a local pnpm dev dependency", async () => {
  const root = await gitProject();
  try {
    const first = await initializeRepository({ cwd: root });
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const dependency = manifest.devDependencies.metafac as string;
    assert.equal(first.dependencyInstalled, true);
    assert.match(dependency, /^link:/);
    assert.equal(resolve(dependency.slice("link:".length)), process.cwd());
    await initializeRepository({ cwd: root });
    assert.equal(JSON.parse(await readFile(join(root, "package.json"), "utf8")).devDependencies.metafac, dependency);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init refuses to replace a different metafac dependency", async () => {
  const root = await gitProject();
  const manifest = { name: "consumer", devDependencies: { metafac: "^0.1.0" } };
  await writeFile(join(root, "package.json"), JSON.stringify(manifest));
  try {
    await assert.rejects(initializeRepository({ cwd: root }), /refusing to replace it/);
    assert.deepEqual(JSON.parse(await readFile(join(root, "package.json"), "utf8")), manifest);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init supports an existing lowercase agents.md without replacing its content", async () => {
  const root = await gitProject();
  const lowerInstructions = join(root, "agents.md");
  await writeFile(lowerInstructions, "Keep this file.\n");
  try {
    const result = await initializeRepository({ cwd: root, installDependency: async () => {} });
    assert.equal(result.instructionsPath, lowerInstructions);
    assert.match(await readFile(lowerInstructions, "utf8"), /^Keep this file\./);
    await assert.rejects(readFile(join(root, "AGENTS.md")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init refuses to overwrite modified skill content or edited managed instructions", async () => {
  const root = await gitProject();
  const skillPath = join(root, ".agents", "skills", "metafac", "SKILL.md");
  await mkdir(join(root, ".agents", "skills", "metafac"), { recursive: true });
  await writeFile(skillPath, "User-customized skill\n");
  try {
    await assert.rejects(initializeRepository({ cwd: root, installDependency: async () => {} }), /preserve it and merge updates manually/);
    assert.equal(await readFile(skillPath, "utf8"), "User-customized skill\n");
  } finally { await rm(root, { recursive: true, force: true }); }

  const secondRoot = await gitProject();
  const instructionsPath = join(secondRoot, "AGENTS.md");
  const editedManagedInstructions = `${managedStart}\nUser edited this section.\n<!-- END METAFAC MANAGED INSTRUCTIONS -->\n`;
  await writeFile(instructionsPath, editedManagedInstructions);
  try {
    await assert.rejects(initializeRepository({ cwd: secondRoot, installDependency: async () => {} }), /Metafac instructions were modified/);
    assert.equal(await readFile(instructionsPath, "utf8"), editedManagedInstructions);
  } finally { await rm(secondRoot, { recursive: true, force: true }); }
});

test("configuration parser continues to reject unsupported configuration", async () => {
  const root = await gitProject();
  try {
    await assert.rejects(readMetafacConfig(root), /No \.metafac\.json found/);
    assert.throws(() => parseMetafacConfig({ version: 2, workflow: availableWorkflows[0]!.name }), /version 1/);
    assert.throws(() => parseMetafacConfig({ version: 1, workflow: "missing" }), /registered/);
    assert.throws(() => parseMetafacConfig({ version: 1, workflow: availableWorkflows[0]!.name, extra: true }), /unsupported fields/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
