import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCapabilityRegistry } from "../src/integrations/capability-registry.js";

test("machine-readable registry covers every public API entrypoint and declared tool contract", async () => {
  const manifest = JSON.parse(await readFile("api-reports/public-api-manifest.json", "utf8")) as {
    entrypoints: { subpath: string; alias: string }[];
  };
  const recorded = JSON.parse(await readFile("docs/reference/capability-registry.json", "utf8"));
  assert.deepEqual(recorded, createCapabilityRegistry(manifest.entrypoints));
  assert.equal(recorded.entrypoints.length, manifest.entrypoints.length);
  assert.ok(recorded.entrypoints.some(({ subpath }: { subpath: string }) => subpath === "./integrations/coverage-evidence"));
  for (const tool of Object.values(recorded.agentTools) as { effect: string; credentials: unknown[]; input: object; result: object }[]) {
    assert.ok(tool.effect);
    assert.ok(Array.isArray(tool.credentials));
    assert.ok(tool.input);
    assert.ok(tool.result);
  }
});
