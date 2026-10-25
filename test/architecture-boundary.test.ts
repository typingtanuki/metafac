import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const root = process.cwd();
const providerMechanics = /node:child_process|\bexecFile\b|\bspawn\b|\bfetch\s*\(|https?:\/\//;

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  const nested = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => sourceFiles(join(directory, entry.name))));
  return [...entries.filter((entry) => entry.isFile() && entry.name.endsWith(".ts")).map((entry) => join(directory, entry.name)), ...nested.flat()];
}

test("workflow code consumes integrations instead of implementing provider process or network I/O", async () => {
  for (const file of await sourceFiles("src/workflow")) {
    const source = await readFile(join(root, file), "utf8");
    assert.doesNotMatch(source, providerMechanics, `${file} must not implement provider I/O`);
  }
});
