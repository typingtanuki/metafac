import type { PluginEntryMetadata, PluginEffect } from "../../plugins/types.js";

export const CHECK_RESULT_SCHEMA = {
  anyOf: [{ const: true, type: "boolean" }, { minLength: 1, type: "string" }],
};

export function checkMetadata(
  title: string,
  summary: string,
  description: string,
  effects: readonly PluginEffect[] = ["read-only"],
): PluginEntryMetadata {
  return {
    title,
    summary,
    description,
    resultSchema: CHECK_RESULT_SCHEMA,
    effects,
    credentials: [],
    requiredTools: [],
  };
}
