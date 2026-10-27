import assert from "node:assert/strict";
import { test } from "node:test";
import { textToolsPlugin } from "./fixtures/plugins/text-tools.js";
import { validatePluginDefinition } from "../src/plugins/index.js";
import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "../src/plugins/types.js";

const packageName = "@example/metafac-plugin-text-tools";

test("supported plugin API majors cannot be widened at runtime", () => {
  assert.deepEqual(SUPPORTED_METAFAC_PLUGIN_API_VERSIONS, [1]);
  assert.equal(Object.isFrozen(SUPPORTED_METAFAC_PLUGIN_API_VERSIONS), true);
  assert.throws(() => (SUPPORTED_METAFAC_PLUGIN_API_VERSIONS as unknown as number[]).push(2), TypeError);
});

test("plugin entries describe stable schemas and run directly without workflow context", async () => {
  const plugin = validatePluginDefinition(packageName, textToolsPlugin);
  assert.deepEqual(plugin.entries.map(({ id, kind }) => ({ id, kind })), [
    { id: `${packageName}#word-count`, kind: "step" },
    { id: `${packageName}#contains-word`, kind: "check" },
  ]);

  const [step, check] = plugin.entries;
  assert.equal(step.description.title, "Count words");
  assert.deepEqual(step.validateInput({ text: "one two" }), []);
  assert.deepEqual(step.validateInput({ text: 1 }), ["input/text must be string"]);
  const stepResult = await step.invoke({ text: "one two" });
  assert.deepEqual(stepResult, { wordCount: 2 });
  assert.deepEqual(step.validateResult(stepResult), []);
  assert.deepEqual(step.validateResult({ wordCount: "many" }), ["result/wordCount must be integer"]);
  assert.equal(await check.invoke({ text: "One small step", word: "step" }), true);
  assert.deepEqual(check.validateResult(false), []);
});

test("plugin API rejects incompatible versions, duplicate IDs, missing operations, and invalid schemas", () => {
  assert.throws(() => validatePluginDefinition(packageName, { ...textToolsPlugin, apiVersion: 2 }), /unsupported API version/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 1,
    steps: [textToolsPlugin.steps![0]],
    checks: [{ ...textToolsPlugin.checks![0], id: "word-count" }],
  }), /duplicate entry ID/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 1,
    steps: [{ id: "invalid", describe: () => ({ ...textToolsPlugin.steps![0].describe(), inputSchema: { type: "mystery" } }), run: () => true }],
  }), /inputSchema is not a valid JSON Schema/);
  assert.throws(() => validatePluginDefinition(packageName, { apiVersion: 1, steps: [{ id: "missing-run", describe: () => ({}) }] }), /must provide run/);
  const step = textToolsPlugin.steps![0];
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 1,
    steps: [{ ...step, describe: async () => step.describe() }],
  }), /describe\(\) must be synchronous/);
});

test("plugin descriptions reject malformed effect declarations and overlong text", () => {
  const step = textToolsPlugin.steps![0];
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 1,
    steps: [{ ...step, describe: () => ({ ...step.describe(), effects: [] }) }],
  }), /effects must contain/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 1,
    steps: [{ ...step, describe: () => ({ ...step.describe(), description: "x".repeat(4001) }) }],
  }), /description must be a non-empty string/);
});
