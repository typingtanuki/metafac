import { Buffer } from "node:buffer";
import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "./types.js";
import type { MetafacCheck, MetafacStep, PluginEffect, PluginEntryDescription, PluginEntryMetadata, PluginRuntimeContext, ValidatedPlugin, ValidatedPluginEntry } from "./types.js";
import { compilePluginSchema, pluginSchemaToJsonSchema, requirePluginZodSchema, validatePluginValue, validateZodPluginValue } from "./schema.js";

const MAX_ENTRIES = 100;
const MAX_DESCRIPTOR_BYTES = 16 * 1024;
const MAX_EXAMPLES = 5;
const ENTRY_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const effects = new Set<PluginEffect>(["read-only", "local-execution", "local-write", "network-read", "remote-write", "operation-dependent"]);

/** Validate a loaded plugin once and bind its descriptions and schema validators. */
export function validatePluginDefinition(packageName: string, value: unknown): ValidatedPlugin {
  const plugin = record(value, "plugin default export");
  const apiVersion = plugin.apiVersion;
  if (!SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.includes(apiVersion as (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number])) {
    throw new Error(`Plugin ${packageName} uses unsupported API version ${String(apiVersion)}; this host supports ${SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.join(", ")}`);
  }

  const steps = readEntries<MetafacStep<any, any>>(plugin.steps, "steps");
  const checks = readEntries<MetafacCheck<any, any>>(plugin.checks, "checks");
  if (steps.length + checks.length === 0) throw new Error(`Plugin ${packageName} must export at least one step or check`);
  if (steps.length + checks.length > MAX_ENTRIES) throw new Error(`Plugin ${packageName} exceeds the ${MAX_ENTRIES}-entry limit`);

  const ids = new Set<string>();
  const entries = [
    ...steps.map((entry) => validateEntry(packageName, entry, "step", ids)),
    ...checks.map((entry) => validateEntry(packageName, entry, "check", ids)),
  ];
  return { packageName, apiVersion: apiVersion as ValidatedPlugin["apiVersion"], entries };
}

function readEntries<T>(value: unknown, label: string): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Plugin ${label} must be an array`);
  return value;
}

function validateEntry(packageName: string, value: unknown, kind: "step" | "check", ids: Set<string>): ValidatedPluginEntry {
  const entry = record(value, `${kind} entry`);
  const localId = entry.id;
  if (typeof localId !== "string" || !ENTRY_ID.test(localId)) throw new Error(`${kind} ID must match ${ENTRY_ID}`);
  if (ids.has(localId)) throw new Error(`Plugin ${packageName} contains duplicate entry ID '${localId}'`);
  ids.add(localId);
  if (typeof entry.describe !== "function") throw new Error(`${kind} '${localId}' must provide describe()`);
  if (kind === "step" && typeof entry.run !== "function") throw new Error(`Step '${localId}' must provide run()`);
  if (kind === "check" && typeof entry.evaluate !== "function") throw new Error(`Check '${localId}' must provide evaluate()`);

  const metadata = entry.describe();
  if (metadata && typeof (metadata as { then?: unknown }).then === "function") throw new Error(`${kind} '${localId}' describe() must be synchronous`);
  if (metadata && typeof metadata === "object" && (Object.hasOwn(metadata, "inputSchema") || Object.hasOwn(metadata, "contextSchema"))) {
    throw new Error(`${kind} '${localId}' must declare inputSchema and contextSchema on the entry, not in describe()`);
  }
  const inputSchema = requirePluginZodSchema(entry.inputSchema, `${kind} '${localId}' inputSchema`);
  const contextSchema = requirePluginZodSchema(entry.contextSchema, `${kind} '${localId}' contextSchema`);
  const description: PluginEntryDescription = {
    ...(metadata as PluginEntryMetadata),
    inputSchema: pluginSchemaToJsonSchema(inputSchema, `${kind} '${localId}' inputSchema`),
    contextSchema: pluginSchemaToJsonSchema(contextSchema, `${kind} '${localId}' contextSchema`),
  };
  validateDescription(description, kind, localId);
  const resultValidator = compilePluginSchema(description.resultSchema, `${kind} '${localId}' resultSchema`);
  const base = {
    id: `${packageName}#${localId}`,
    localId,
    packageName,
    description,
    validateInput: (input: unknown) => validateZodPluginValue(inputSchema, input, "input"),
    validateContext: (context: unknown) => validateZodPluginValue(contextSchema, context, "context"),
    validateResult: (result: unknown) => validatePluginValue(resultValidator, result, "result"),
  };

  if (kind === "step") {
    const run = entry.run as (input: unknown, context: unknown, runtime?: PluginRuntimeContext) => unknown;
    return { ...base, kind, invoke: async (input, context, runtime) => run.call(entry, input, context, runtime) };
  }
  const evaluate = entry.evaluate as (input: unknown, context: unknown) => unknown;
  return { ...base, kind, invoke: async (input, context) => evaluate.call(entry, input, context) };
}

function validateDescription(value: unknown, kind: string, id: string): asserts value is PluginEntryDescription {
  const label = `${kind} '${id}' description`;
  const description = record(value, label);
  for (const [field, maxLength] of [["title", 100], ["summary", 240], ["description", 4000]] as const) {
    if (typeof description[field] !== "string" || !description[field].trim() || description[field].length > maxLength) {
      throw new Error(`${label}.${field} must be a non-empty string of at most ${maxLength} characters`);
    }
  }
  if (!Array.isArray(description.effects) || description.effects.length === 0 || description.effects.some((effect) => !effects.has(effect))) {
    throw new Error(`${label}.effects must contain one or more supported effect names`);
  }
  for (const field of ["credentials", "requiredTools"] as const) {
    if (!Array.isArray(description[field]) || description[field].some((item) => typeof item !== "string" || !item.trim())) {
      throw new Error(`${label}.${field} must be an array of non-empty strings`);
    }
  }
  if (description.examples !== undefined && (!Array.isArray(description.examples) || description.examples.length > MAX_EXAMPLES)) {
    throw new Error(`${label}.examples must contain at most ${MAX_EXAMPLES} examples`);
  }
  if (description.examples !== undefined) {
    for (const [index, example] of description.examples.entries()) {
      const item = record(example, `${label}.examples[${index}]`);
      if (!Object.hasOwn(item, "input") || !Object.hasOwn(item, "context") || !Object.hasOwn(item, "result")) {
        throw new Error(`${label}.examples[${index}] requires input, context, and result`);
      }
      if (item.description !== undefined && (typeof item.description !== "string" || item.description.length > 500)) {
        throw new Error(`${label}.examples[${index}].description must be a string of at most 500 characters`);
      }
    }
  }
  if (description.docsUrl !== undefined) {
    if (typeof description.docsUrl !== "string") throw new Error(`${label}.docsUrl must be an HTTPS URL`);
    let url: URL;
    try { url = new URL(description.docsUrl); } catch { throw new Error(`${label}.docsUrl must be an HTTPS URL`); }
    if (url.protocol !== "https:") throw new Error(`${label}.docsUrl must be an HTTPS URL`);
  }
  const bytes = Buffer.byteLength(JSON.stringify(description));
  if (bytes > MAX_DESCRIPTOR_BYTES) throw new Error(`${label} exceeds ${MAX_DESCRIPTOR_BYTES} bytes`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
