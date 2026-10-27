import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const root = process.cwd();
const workflowDependency = /from\s+["'][^"']*\/workflow\//;
const providerMechanics = /node:child_process|\bexecFile\b|\bspawn\b|\bfetch\s*\(|https?:\/\//;

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  const nested = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => sourceFiles(join(directory, entry.name))));
  return [...entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts")).map((entry) => join(directory, entry.name)), ...nested.flat()];
}

test("integrations stay independent from workflow contracts while workflow code consumes integrations", async () => {
  for (const file of await sourceFiles("src/integrations")) {
    const source = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(source, workflowDependency, `${file} must not depend on workflow contracts`);
  }
  for (const file of await sourceFiles("src/workflow")) {
    const source = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(source, providerMechanics, `${file} must not implement provider I/O`);
  }
});
