import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  try {
    const result = await initializeRepository({ cwd: nested });
    assert.equal(result.repositoryPath, root);
    assert.deepEqual(result.skills, ["metafac"]);
    assert.equal(result.instructionsPath, instructionsPath);
    assert.equal(await readFile(skillPath, "utf8"), await readFile(skillSourcePath, "utf8"));
    const instructions = await readFile(instructionsPath, "utf8");
    assert.ok(instructions.startsWith(originalInstructions));
    assert.equal(instructions.split(managedStart).length - 1, 1);
    await assert.rejects(readFile(join(root, METAFAC_CONFIG_FILE)), { code: "ENOENT" });

    await initializeRepository({ cwd: root });
    assert.equal(await readFile(instructionsPath, "utf8"), instructions);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init supports an existing lowercase agents.md without replacing its content", async () => {
  const root = await gitProject();
  const lowerInstructions = join(root, "agents.md");
  await writeFile(lowerInstructions, "Keep this file.\n");
  try {
    const result = await initializeRepository({ cwd: root });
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
    await assert.rejects(initializeRepository({ cwd: root }), /preserve it and merge updates manually/);
    assert.equal(await readFile(skillPath, "utf8"), "User-customized skill\n");
  } finally { await rm(root, { recursive: true, force: true }); }

  const secondRoot = await gitProject();
  const instructionsPath = join(secondRoot, "AGENTS.md");
  const editedManagedInstructions = `${managedStart}\nUser edited this section.\n<!-- END METAFAC MANAGED INSTRUCTIONS -->\n`;
  await writeFile(instructionsPath, editedManagedInstructions);
  try {
    await assert.rejects(initializeRepository({ cwd: secondRoot }), /Metafac instructions were modified/);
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
