import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { validatePluginPackage } from "../src/plugins/index.js";

const tempRoot = await mkdtemp(join(tmpdir(), "metafac-plugin-validation-"));
after(() => rm(tempRoot, { recursive: true, force: true }));
const examplePackage = resolve("examples/plugins/text-tools");

test("a separately authored plugin package validates its manifest, schemas, and exported operations", async () => {
  const result = await validatePluginPackage(examplePackage, {
    expectedName: "@metafac/metafac-plugin-text-tools-example",
    expectedVersion: "1.0.0",
  });
  assert.equal(result.apiVersion, 2);
  assert.equal(result.entrypoint, "./index.js");
  assert.deepEqual(result.plugin.entries.map(({ id, kind }) => ({ id, kind })), [
    { id: "@metafac/metafac-plugin-text-tools-example#word-count", kind: "step" },
    { id: "@metafac/metafac-plugin-text-tools-example#contains-word", kind: "check" },
  ]);
  assert.deepEqual(await result.plugin.entries[0].invoke({ text: "one two" }, {}), { wordCount: 2 });
});

test("package validation rejects missing metadata, invalid identity, and incompatible API versions", async () => {
  const root = join(tempRoot, "invalid-package");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "Bad Name", version: "not-semver" }));
  await assert.rejects(validatePluginPackage(root), /canonical npm name/);
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "@acme/metafac-plugin-test", version: "1.0.0-beta.1" }));
  await assert.rejects(validatePluginPackage(root), /exact stable semantic version/);
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "@acme/metafac-plugin-test", version: "1.0.0" }));
  await assert.rejects(validatePluginPackage(root), /metafac field must be an object/);
  const importedMarker = "__metafac_incompatible_package_imported";
  const globalState = globalThis as Record<string, unknown>;
  delete globalState[importedMarker];
  await writeFile(join(root, "index.js"), `globalThis[${JSON.stringify(importedMarker)}] = true;\nexport default {};\n`);
  await writeFile(join(root, "package.json"), JSON.stringify({
    name: "@acme/metafac-plugin-test",
    version: "1.0.0",
    type: "module",
    metafac: { apiVersion: 3, entrypoint: "./index.js" },
  }));
  await assert.rejects(validatePluginPackage(root), /unsupported metafac.apiVersion.*host supports 2/);
  assert.equal(globalState[importedMarker], undefined);
});

test("package validation rejects entrypoint traversal and manifest version mismatches", async () => {
  const root = join(tempRoot, "unsafe-package");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({
    name: "@acme/metafac-plugin-test",
    version: "1.0.0",
    type: "module",
    metafac: { apiVersion: 2, entrypoint: "../outside.js", effects: ["read-only"], credentials: [], requiredTools: [] },
  }));
  await assert.rejects(validatePluginPackage(root), /without traversal segments/);

  await assert.rejects(validatePluginPackage(examplePackage, { expectedName: "@acme/metafac-plugin-other" }), /does not match expected name/);
  await assert.rejects(validatePluginPackage(examplePackage, { expectedVersion: "2.0.0" }), /does not match expected version/);
});
