import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";
import type { ZodType } from "zod";
import type { PluginJsonSchema } from "./types.js";

const MAX_SCHEMA_ERRORS = 20;
const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: false });

export function compilePluginSchema(schema: PluginJsonSchema, label: string) {
  try {
    return ajv.compile(schema);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} is not a valid JSON Schema: ${detail}`, { cause: error });
  }
}

export function requirePluginZodSchema(value: unknown, label: string): ZodType {
  if (!isZodSchema(value)) throw new Error(`${label} must be a Zod v4 schema`);
  return value;
}

export function pluginSchemaToJsonSchema(schema: ZodType, label: string): PluginJsonSchema {
  try {
    return z.toJSONSchema(schema, { io: "input" }) as PluginJsonSchema;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} cannot be represented as JSON Schema: ${detail}`, { cause: error });
  }
}

export function validateZodPluginValue(schema: ZodType, value: unknown, label: string): string[] {
  const result = schema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.slice(0, MAX_SCHEMA_ERRORS).map((issue) => {
    const path = issue.path.length ? `/${issue.path.map(String).join("/")}` : "";
    return `${label}${path} ${issue.message}`;
  });
}

function isZodSchema(value: unknown): value is ZodType {
  return !!value && typeof value === "object" && "safeParse" in value && typeof value.safeParse === "function";
}

export function validatePluginValue(validator: ReturnType<typeof compilePluginSchema>, value: unknown, label: string): string[] {
  if (validator(value)) return [];
  return (validator.errors ?? []).slice(0, MAX_SCHEMA_ERRORS).map((error) => `${label}${error.instancePath || ""} ${error.message ?? "is invalid"}`);
}
