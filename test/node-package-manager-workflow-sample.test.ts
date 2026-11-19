import assert from "node:assert/strict";
import { test } from "node:test";
import { validateWorkflow } from "../src/workflow/runner.js";
import { createNodePackageManagerWorkflow } from "../examples/workflows/node-package-manager-check.js";

test("packaged Node package manager sample creates a valid caller-owned workflow", () => {
  const workflow = createNodePackageManagerWorkflow("pnpm");
  assert.equal(validateWorkflow(workflow), undefined);
  assert.deepEqual(workflow.steps.map(({ name }) => name), [
    "Run tests with pnpm",
    "Run build with pnpm",
    "Run lint with pnpm",
  ]);
});
