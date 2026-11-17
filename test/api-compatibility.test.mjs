import assert from "node:assert/strict";
import { test } from "node:test";
import { compareApiSnapshots } from "../scripts/api-compatibility.mjs";

function snapshot(report, subpaths = ["./plugins"]) {
  return {
    entrypoints: subpaths.map((subpath) => ({ subpath, alias: `api_${subpath}` })),
    report,
  };
}

test("API compatibility comparison flags removed declarations as potentially breaking", () => {
  const previous = snapshot("export declare function publish(value: string): void;\n");
  const current = snapshot("export declare function publish(): void;\n");
  const comparison = compareApiSnapshots(previous, current);

  assert.equal(comparison.changed, true);
  assert.equal(comparison.potentiallyBreaking, true);
  assert.deepEqual(comparison.removedLines, ["export declare function publish(value: string): void;"]);
});

test("API compatibility comparison distinguishes additive declarations", () => {
  const previous = snapshot("export declare function inspect(): void;\n");
  const current = snapshot(
    "export declare function inspect(): void;\nexport declare function verify(): void;\n",
    ["./plugins", "./integrations/verify"],
  );
  const comparison = compareApiSnapshots(previous, current);

  assert.equal(comparison.changed, true);
  assert.equal(comparison.potentiallyBreaking, false);
  assert.deepEqual(comparison.addedSubpaths, ["./integrations/verify"]);
  assert.deepEqual(comparison.addedLines, ["export declare function verify(): void;"]);
});

test("API compatibility comparison flags removed package subpaths", () => {
  const previous = snapshot("export declare namespace api_plugins {}\n", ["./plugins", "./integrations/cache"]);
  const current = snapshot("export declare namespace api_plugins {}\n");
  const comparison = compareApiSnapshots(previous, current);

  assert.equal(comparison.potentiallyBreaking, true);
  assert.deepEqual(comparison.removedSubpaths, ["./integrations/cache"]);
});
