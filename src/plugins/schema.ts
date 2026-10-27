import { Ajv2020 } from "ajv/dist/2020.js";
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

export function validatePluginValue(validator: ReturnType<typeof compilePluginSchema>, value: unknown, label: string): string[] {
  if (validator(value)) return [];
  return (validator.errors ?? []).slice(0, MAX_SCHEMA_ERRORS).map((error) => `${label}${error.instancePath || ""} ${error.message ?? "is invalid"}`);
}
