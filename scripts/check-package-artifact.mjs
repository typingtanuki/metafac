import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { assertPackageExports } from "./package-exports.mjs";


const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function inspectPack(path) {
  const args = ["pack", "--dry-run", "--ignore-scripts", "--json", ...(path ? [path] : [])];
  const result = spawnSync(npmCommand, args, { encoding: "utf8", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm pack failed: ${result.stderr.trim()}`);
  const [pack] = JSON.parse(result.stdout);
  return new Map(pack.files.map(({ path: filePath, mode }) => [filePath, mode]));
}

const packageManifest = JSON.parse(readFileSync("package.json", "utf8"));
const rootFiles = inspectPack();
const publicEntrypoints = assertPackageExports(packageManifest.exports, rootFiles);
for (const [name, target] of Object.entries(packageManifest.bin ?? {})) {
  const packagedPath = target.replace(/^\.\//u, "");
  assert.equal(rootFiles.has(packagedPath), true, `package bin '${name}' is missing from the npm artifact`);
  if (process.platform !== "win32") {
    assert.notEqual((rootFiles.get(packagedPath) ?? 0) & 0o111, 0, `package bin '${name}' is not executable in the npm artifact`);
  }
}
for (const requiredFile of [
  "dist/plugins/index.js",
  "docs/reference/plugin-api.md",
  "docs/how-to-guides/migrate-to-plugins.md",
  "examples/plugins/text-tools/package.json",
  "agent/skills/metafac/SKILL.md",
]) {
  assert.equal(rootFiles.has(requiredFile), true, `required release file '${requiredFile}' is missing from the npm artifact`);
}

const exampleManifest = JSON.parse(readFileSync("examples/plugins/text-tools/package.json", "utf8"));
assert.equal(exampleManifest.metafac?.apiVersion, 2, "example plugin must declare a supported API version");
const exampleFiles = inspectPack("examples/plugins/text-tools");
for (const requiredFile of ["package.json", "index.js", "README.md"]) {
  assert.equal(exampleFiles.has(requiredFile), true, `example plugin artifact is missing '${requiredFile}'`);
}

const typeCheck = spawnSync(pnpmCommand, ["exec", "attw", "--pack", ".", "--profile", "esm-only", "--entrypoints", ...publicEntrypoints], {
  encoding: "utf8",
  shell: process.platform === "win32",
  maxBuffer: 8 * 1024 * 1024,
});
if (typeCheck.error) throw typeCheck.error;
if (typeCheck.status !== 0) {
  throw new Error(`Are the Types Wrong failed for the packed ESM artifact:\n${typeCheck.stdout.trim()}\n${typeCheck.stderr.trim()}`);
}
