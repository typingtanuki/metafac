import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

test("init stores the selected registered workflow at the repository root", async () => {
  const root = await gitProject();
  const nested = join(root, "nested");
  await mkdir(nested);
  try {
    let choices: readonly { name: string }[] = [];
    const selected = availableWorkflows[0]!.name;
    const result = await initializeRepository({
      cwd: nested,
      selectWorkflow: async (workflows) => { choices = workflows; return selected; },
    });
    assert.equal(result?.configPath, join(root, METAFAC_CONFIG_FILE));
    assert.deepEqual(choices.map(({ name }) => name), availableWorkflows.map(({ name }) => name));
    assert.deepEqual(JSON.parse(await readFile(join(root, METAFAC_CONFIG_FILE), "utf8")), { version: 1, workflow: selected });
    assert.deepEqual(await readMetafacConfig(root), { version: 1, workflow: selected });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init does not overwrite existing config without confirmation and replaces it after confirmation", async () => {
  const root = await gitProject();
  const configPath = join(root, METAFAC_CONFIG_FILE);
  const original = "{\"keep\":true}\n";
  await writeFile(configPath, original);
  try {
    let promptedForWorkflow = false;
    const skipped = await initializeRepository({
      cwd: root,
      confirmOverwrite: async () => false,
      selectWorkflow: async () => { promptedForWorkflow = true; return availableWorkflows[0]!.name; },
    });
    assert.equal(skipped, undefined);
    assert.equal(promptedForWorkflow, false);
    assert.equal(await readFile(configPath, "utf8"), original);

    const selected = availableWorkflows.at(-1)!.name;
    await initializeRepository({ cwd: root, confirmOverwrite: async () => true, selectWorkflow: async () => selected });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), { version: 1, workflow: selected });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init rejects invalid selection and config parser rejects unsupported configuration", async () => {
  const root = await gitProject();
  try {
    await assert.rejects(initializeRepository({ cwd: root, selectWorkflow: async () => "Unknown workflow" }), /registered by this metafac version/);
    await assert.rejects(readMetafacConfig(root), /No \.metafac\.json found/);
    assert.throws(() => parseMetafacConfig({ version: 2, workflow: availableWorkflows[0]!.name }), /version 1/);
    assert.throws(() => parseMetafacConfig({ version: 1, workflow: "missing" }), /registered/);
    assert.throws(() => parseMetafacConfig({ version: 1, workflow: availableWorkflows[0]!.name, extra: true }), /unsupported fields/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
