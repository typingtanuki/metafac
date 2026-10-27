import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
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

test("init upgrades unchanged managed skills and records the new content hash", async () => {
  const root = await gitProject();
  const skillDirectory = join(root, ".agents", "skills", "metafac");
  const skillPath = join(skillDirectory, "SKILL.md");
  const ownershipPath = join(skillDirectory, ".metafac-skill.json");
  const current = await readFile(skillSourcePath, "utf8");
  const oldContent = `${current}\nOlder metafac guidance.\n`;
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(skillPath, oldContent);
  await writeFile(ownershipPath, JSON.stringify({ version: 1, sha256: createHash("sha256").update(oldContent).digest("hex") }));
  try {
    await initializeRepository({ cwd: root, installDependency: async () => {} });
    assert.equal(await readFile(skillPath, "utf8"), current);
    assert.equal(JSON.parse(await readFile(ownershipPath, "utf8")).sha256, createHash("sha256").update(current).digest("hex"));
    await initializeRepository({ cwd: root, installDependency: async () => {} });
    assert.equal(await readFile(skillPath, "utf8"), current);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init preserves a locally edited skill even if it has an ownership marker", async () => {
  const root = await gitProject();
  const skillDirectory = join(root, ".agents", "skills", "metafac");
  const skillPath = join(skillDirectory, "SKILL.md");
  const original = await readFile(skillSourcePath, "utf8");
  const customized = `${original}\nUser customization.\n`;
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(skillPath, customized);
  await writeFile(join(skillDirectory, ".metafac-skill.json"), JSON.stringify({ version: 1, sha256: createHash("sha256").update(original).digest("hex") }));
  try {
    await assert.rejects(initializeRepository({ cwd: root, installDependency: async () => {} }), /preserve it and merge updates manually/);
    assert.equal(await readFile(skillPath, "utf8"), customized);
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
    assert.equal(await realpath(result.instructionsPath), await realpath(lowerInstructions));
    assert.match(await readFile(result.instructionsPath, "utf8"), /^Keep this file\./);
    await assert.rejects(readFile(join(root, "AGENTS.md")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init refuses to overwrite modified skills but updates the managed instruction block in place", async () => {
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
  const editedManagedInstructions = `Project guidance before.\n\n${managedStart}\nOld metafac guidance.\n<!-- END METAFAC MANAGED INSTRUCTIONS -->\n\nProject guidance after.\n`;
  await writeFile(instructionsPath, editedManagedInstructions);
  try {
    await initializeRepository({ cwd: secondRoot, installDependency: async () => {} });
    const updated = await readFile(instructionsPath, "utf8");
    assert.match(updated, /Project guidance before\./);
    assert.match(updated, /Project guidance after\./);
    assert.equal(updated.split(managedStart).length - 1, 1);
    assert.ok(updated.includes("Run metafac prime to inspect"));
    assert.ok(!updated.includes("Old metafac guidance."));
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
