import type { AnySchema } from "ajv/dist/2020.js";
import type * as z from "zod";

export const METAFAC_PLUGIN_API_VERSION = 2 as const;
export const SUPPORTED_METAFAC_PLUGIN_API_VERSIONS = Object.freeze([METAFAC_PLUGIN_API_VERSION] as const);

export type PluginApiVersion = (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number];
export type PluginJsonSchema = AnySchema;
export type PluginEffect = "read-only" | "local-execution" | "local-write" | "network-read" | "remote-write" | "operation-dependent";
export type PluginExample = { description?: string; input: unknown; context: unknown; result: unknown };

/** Descriptive metadata returned by a plugin entry's synchronous describe() method. */
export type PluginEntryMetadata = {
  title: string;
  summary: string;
  description: string;
  resultSchema: PluginJsonSchema;
  effects: readonly PluginEffect[];
  credentials: readonly string[];
  requiredTools: readonly string[];
  examples?: readonly PluginExample[];
  docsUrl?: string;
};

/** Agent-facing description with JSON Schema generated from the entry's Zod schemas. */
export type PluginEntryDescription = PluginEntryMetadata & {
  inputSchema: PluginJsonSchema;
  contextSchema: PluginJsonSchema;
};

/** Explicit execution context; operation inputs remain independently serializable. */
export type PluginRuntimeContext = {
  signal?: AbortSignal;
  workingDirectory?: string;
};

export type MetafacStep<
  InputSchema extends z.ZodType = z.ZodType,
  ContextSchema extends z.ZodType = z.ZodType,
  Output = unknown,
> = {
  id: string;
  inputSchema: InputSchema;
  contextSchema: ContextSchema;
  describe(): PluginEntryMetadata;
  run(input: z.input<InputSchema>, context: z.input<ContextSchema>, runtime?: PluginRuntimeContext): Output | Promise<Output>;
};

/** Checks are pure evaluators over their explicit input and declared context. */
export type MetafacCheck<
  InputSchema extends z.ZodType = z.ZodType,
  ContextSchema extends z.ZodType = z.ZodType,
  Output = unknown,
> = {
  id: string;
  inputSchema: InputSchema;
  contextSchema: ContextSchema;
  describe(): PluginEntryMetadata;
  evaluate(input: z.input<InputSchema>, context: z.input<ContextSchema>): Output | Promise<Output>;
};

/** Default export from a plugin entrypoint. IDs are local to the canonical package. */
export type MetafacPlugin = {
  apiVersion: PluginApiVersion;
  steps?: readonly MetafacStep<any, any>[];
  checks?: readonly MetafacCheck<any, any>[];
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
  validateContext(value: unknown): string[];
  validateResult(value: unknown): string[];
};

export type ValidatedPluginStepEntry = ValidatedPluginEntryBase & {
  kind: "step";
  invoke(input: unknown, context: unknown, runtime?: PluginRuntimeContext): Promise<unknown>;
};

export type ValidatedPluginCheckEntry = ValidatedPluginEntryBase & {
  kind: "check";
  invoke(input: unknown, context: unknown): Promise<unknown>;
};

export type ValidatedPluginEntry = ValidatedPluginStepEntry | ValidatedPluginCheckEntry;

export type ValidatedPlugin = {
  packageName: string;
  apiVersion: PluginApiVersion;
  entries: readonly ValidatedPluginEntry[];
};
