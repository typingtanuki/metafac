import assert from "node:assert/strict";
import { test } from "node:test";
import { textToolsPlugin } from "./fixtures/plugins/text-tools.js";
import { validatePluginDefinition } from "../src/plugins/index.js";
import { z } from "zod";
import type { MetafacCheck, MetafacStep } from "../src/plugins/types.js";
import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "../src/plugins/types.js";

const packageName = "@example/metafac-plugin-text-tools";

test("supported plugin API majors cannot be widened at runtime", () => {
  assert.deepEqual(SUPPORTED_METAFAC_PLUGIN_API_VERSIONS, [2]);
  assert.equal(Object.isFrozen(SUPPORTED_METAFAC_PLUGIN_API_VERSIONS), true);
  assert.throws(() => (SUPPORTED_METAFAC_PLUGIN_API_VERSIONS as unknown as number[]).push(2), TypeError);
});
test("step and check arguments are derived from their Zod schemas", async () => {
  const inputSchema = z.strictObject({ text: z.string() });
  const contextSchema = z.strictObject({ model: z.enum(["fast", "accurate"]) });
  const step: MetafacStep<typeof inputSchema, typeof contextSchema, string> = {
    id: "typed-step",
    inputSchema,
    contextSchema,
    describe: () => textToolsPlugin.steps![0].describe(),
    run: (input, context) => `${context.model}: ${input.text}`,
  };
  const check: MetafacCheck<typeof inputSchema, typeof contextSchema, boolean> = {
    id: "typed-check",
    inputSchema,
    contextSchema,
    describe: () => textToolsPlugin.steps![0].describe(),
    evaluate: (input, context) => input.text.includes(context.model),
  };

  assert.equal(await step.run({ text: "hello" }, { model: "fast" }), "fast: hello");
  assert.equal(await check.evaluate({ text: "fast model" }, { model: "fast" }), true);
  if (false) {
    // @ts-expect-error input must match inputSchema
    step.run({ text: 123 }, { model: "fast" });
    // @ts-expect-error context must match contextSchema
    step.run({ text: "hello" }, { model: "unknown" });
    // @ts-expect-error check input must match inputSchema
    check.evaluate({ text: 123 }, { model: "fast" });
    // @ts-expect-error check context must match contextSchema
    check.evaluate({ text: "hello" }, { model: "unknown" });
    // @ts-expect-error context is required
    step.run({ text: "hello" });
    // @ts-expect-error check context is required
    check.evaluate({ text: "hello" });
  }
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
  assert.equal(step.validateInput({ text: 1 })[0]?.startsWith("input/text "), true);
  assert.deepEqual(step.validateContext({}), []);
  assert.deepEqual(check.validateContext({}), []);
  assert.notDeepEqual(step.validateContext({ model: "fast" }), []);
  const stepResult = await step.invoke({ text: "one two" }, {});
  assert.deepEqual(stepResult, { wordCount: 2 });
  assert.deepEqual(step.validateResult(stepResult), []);
  assert.deepEqual(step.validateResult({ wordCount: "many" }), ["result/wordCount must be integer"]);
  assert.equal(await check.invoke({ text: "One small step", word: "step" }, {}), true);
  assert.deepEqual(check.validateResult(false), []);
});

test("plugin API rejects incompatible versions, duplicate IDs, missing operations, and non-Zod schemas", () => {
  assert.throws(() => validatePluginDefinition(packageName, { ...textToolsPlugin, apiVersion: 3 }), /unsupported API version/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [textToolsPlugin.steps![0]],
    checks: [{ ...textToolsPlugin.checks![0], id: "word-count" }],
  }), /duplicate entry ID/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [{
      id: "invalid",
      inputSchema: {},
      contextSchema: z.strictObject({}),
      describe: () => textToolsPlugin.steps![0].describe(),
      run: () => true,
    }],
  }), /must be a Zod v4 schema/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [{ id: "missing-run", inputSchema: z.string(), contextSchema: z.strictObject({}), describe: () => textToolsPlugin.steps![0].describe() }],
  }), /must provide run/);
  const step = textToolsPlugin.steps![0];
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [{ ...step, describe: async () => step.describe() }],
  }), /describe\(\) must be synchronous/);
});

test("plugin descriptions reject malformed effect declarations and overlong text", () => {
  const step = textToolsPlugin.steps![0];
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [{ ...step, describe: () => ({ ...step.describe(), effects: [] }) }],
  }), /effects must contain/);
  assert.throws(() => validatePluginDefinition(packageName, {
    apiVersion: 2,
    steps: [{ ...step, describe: () => ({ ...step.describe(), description: "x".repeat(4001) }) }],
  }), /description must be a non-empty string/);
});
