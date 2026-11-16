import assert from "node:assert/strict";
import { test } from "node:test";
import { assertPackageExports } from "../scripts/package-exports.mjs";

const exportsMap = {
  "./workflow/*": { types: "./dist/workflow/*.d.ts", import: "./dist/workflow/*.js" },
  "./integrations/*": { types: "./dist/integrations/*.d.ts", import: "./dist/integrations/*.js" },
  "./plugins": { types: "./dist/plugins/index.d.ts", import: "./dist/plugins/index.js" },
};

const files = (...paths) => new Map(paths.map((path) => [path, 0]));
const validPackageFiles = files(
  "dist/workflow/steps.d.ts", "dist/workflow/steps.js",
  "dist/integrations/commands.d.ts", "dist/integrations/commands.js",
  "dist/plugins/index.d.ts", "dist/plugins/index.js",
);

test("package export validation accepts complete ESM and wildcard declaration targets", () => {
  assert.doesNotThrow(() => assertPackageExports(exportsMap, validPackageFiles));
});

test("package export validation rejects missing declarations and non-matching wildcard targets", () => {
  const missingDeclaration = files(
    "dist/workflow/steps.js", "dist/integrations/commands.d.ts", "dist/integrations/commands.js",
    "dist/plugins/index.d.ts", "dist/plugins/index.js",
  );
  assert.throws(() => assertPackageExports(exportsMap, missingDeclaration), /types wildcard matches no packed files/);

  const staleWildcard = { ...exportsMap, "./workflow/*": { types: "./dist/workflow-v2/*.d.ts", import: "./dist/workflow-v2/*.js" } };
  assert.throws(() => assertPackageExports(staleWildcard, validPackageFiles), /wildcard matches no packed files/);
});

test("package export validation rejects false CommonJS claims and mismatched declaration mappings", () => {
  const cjsExport = { ...exportsMap, "./plugins": { ...exportsMap["./plugins"], require: "./dist/plugins/index.js" } };
  assert.throws(() => assertPackageExports(cjsExport, validPackageFiles), /only ESM import and types/);

  const mismatchedWildcard = { ...exportsMap, "./workflow/*": { types: "./dist/workflow/*.d.ts", import: "./dist/integrations/*.js" } };
  assert.throws(() => assertPackageExports(mismatchedWildcard, validPackageFiles), /select different package files/);
});

test("package export validation requires declaration conditions before import conditions", () => {
  const wrongOrder = { "./plugins": { import: "./dist/plugins/index.js", types: "./dist/plugins/index.d.ts" } };
  assert.throws(() => assertPackageExports(wrongOrder, validPackageFiles), /types condition must precede import/);
});
