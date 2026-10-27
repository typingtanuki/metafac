import type { AnySchema } from "ajv/dist/2020.js";

export const METAFAC_PLUGIN_API_VERSION = 1 as const;
export const SUPPORTED_METAFAC_PLUGIN_API_VERSIONS = Object.freeze([METAFAC_PLUGIN_API_VERSION] as const);

export type PluginApiVersion = (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number];
export type PluginJsonSchema = AnySchema;
export type PluginEffect = "read-only" | "local-execution" | "local-write" | "network-read" | "remote-write" | "operation-dependent";
export type PluginExample = { description?: string; input: unknown; result: unknown };

/** Agent-facing contract returned by a plugin entry's synchronous describe() method. */
export type PluginEntryDescription = {
  title: string;
  summary: string;
  description: string;
  inputSchema: PluginJsonSchema;
  resultSchema: PluginJsonSchema;
  effects: readonly PluginEffect[];
  credentials: readonly string[];
  requiredTools: readonly string[];
  examples?: readonly PluginExample[];
  docsUrl?: string;
};

/** Explicit execution context; operation inputs remain independently serializable. */
export type PluginRuntimeContext = {
  signal?: AbortSignal;
  workingDirectory?: string;
};

export type MetafacStep<I = unknown, O = unknown> = {
  id: string;
  describe(): PluginEntryDescription;
  run(input: I, runtime?: PluginRuntimeContext): O | Promise<O>;
};

/** Checks are pure evaluators and receive no workflow context or ambient runtime. */
export type MetafacCheck<I = unknown, O = unknown> = {
  id: string;
  describe(): PluginEntryDescription;
  evaluate(input: I): O | Promise<O>;
};

/** Default export from a plugin entrypoint. IDs are local to the canonical package. */
export type MetafacPlugin = {
  apiVersion: PluginApiVersion;
  steps?: readonly MetafacStep[];
  checks?: readonly MetafacCheck[];
};

export type MetafacPackageMetadata = {
  apiVersion: number;
  entrypoint: string;
  effects: readonly PluginEffect[];
  credentials: readonly string[];
  requiredTools: readonly string[];
};

type ValidatedPluginEntryBase = {
  id: string;
  localId: string;
  packageName: string;
  description: PluginEntryDescription;
  validateInput(value: unknown): string[];
  validateResult(value: unknown): string[];
};

export type ValidatedPluginStepEntry = ValidatedPluginEntryBase & {
  kind: "step";
  invoke(input: unknown, runtime?: PluginRuntimeContext): Promise<unknown>;
};

export type ValidatedPluginCheckEntry = ValidatedPluginEntryBase & {
  kind: "check";
  invoke(input: unknown): Promise<unknown>;
};

export type ValidatedPluginEntry = ValidatedPluginStepEntry | ValidatedPluginCheckEntry;

export type ValidatedPlugin = {
  packageName: string;
  apiVersion: PluginApiVersion;
  entries: readonly ValidatedPluginEntry[];
};
