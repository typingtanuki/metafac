import { stat, readFile, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { validateCanonicalPackageName, validateStablePluginVersion } from "./spec.js";
import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "./types.js";
import type { MetafacPackageMetadata, ValidatedPlugin } from "./types.js";
import { validatePluginDefinition } from "./validate.js";

const MAX_PACKAGE_JSON_BYTES = 256 * 1024;

export type PluginPackageValidationOptions = {
  expectedName?: string;
  expectedVersion?: string;
};

export type PluginPackageValidationResult = {
  name: string;
  version: string;
  apiVersion: number;
  entrypoint: string;
  plugin: ValidatedPlugin;
};

/** Validate a local plugin package. Importing its entrypoint executes trusted JavaScript. */
export async function validatePluginPackage(packageDirectory: string, options: PluginPackageValidationOptions = {}): Promise<PluginPackageValidationResult> {
  if (typeof packageDirectory !== "string" || !packageDirectory.trim()) throw new Error("Plugin package directory is required");
  const root = await realpath(resolve(packageDirectory)).catch((error) => {
    throw new Error(`Plugin package directory is unavailable: ${packageDirectory}`, { cause: error });
  });
  const manifestPath = join(root, "package.json");
  const manifestStat = await stat(manifestPath).catch((error) => {
    throw new Error(`Plugin package is missing package.json: ${root}`, { cause: error });
  });
  if (!manifestStat.isFile() || manifestStat.size > MAX_PACKAGE_JSON_BYTES) throw new Error(`Plugin package.json must be a file smaller than ${MAX_PACKAGE_JSON_BYTES} bytes`);

  let manifest: Record<string, unknown>;
  try {
    const content = await readFile(manifestPath, "utf8");
    const parsed: unknown = JSON.parse(content);
    manifest = asRecord(parsed, "package.json");
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Plugin package.json is invalid JSON: ${error.message}`, { cause: error });
    throw error;
  }

  const name = requireString(manifest.name, "package.json name");
  validateCanonicalPackageName(name);
  if (options.expectedName !== undefined && name !== options.expectedName) throw new Error(`Plugin package name '${name}' does not match expected name '${options.expectedName}'`);

  const version = requireString(manifest.version, "package.json version");
  validateStablePluginVersion(version);
  if (options.expectedVersion !== undefined && version !== options.expectedVersion) throw new Error(`Plugin package version '${version}' does not match expected version '${options.expectedVersion}'`);

  const metafac = asRecord(manifest.metafac, "package.json metafac field") as unknown as MetafacPackageMetadata;
  if (!Number.isInteger(metafac.apiVersion) || !SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.includes(metafac.apiVersion as (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number])) {
    throw new Error(`Plugin package declares unsupported metafac.apiVersion '${String(metafac.apiVersion)}'; this host supports ${SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.join(", ")}`);
  }
  const entrypoint = requireString(metafac.entrypoint, "package.json metafac.entrypoint");
  const declaredEffects = requireStringArray(metafac.effects, "metafac.effects");
  const declaredCredentials = requireStringArray(metafac.credentials, "metafac.credentials");
  const declaredTools = requireStringArray(metafac.requiredTools, "metafac.requiredTools");
  if (!entrypoint.startsWith("./") || isAbsolute(entrypoint) || entrypoint.split(/[\\/]/u).includes("..")) {
    throw new Error("Plugin metafac.entrypoint must be a package-relative path without traversal segments");
  }
  const entrypointPath = resolve(root, entrypoint);
  const relativePath = relative(root, entrypointPath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Plugin metafac.entrypoint must resolve within the package directory");
  }
  const resolvedEntrypoint = await realpath(entrypointPath).catch((error) => {
    throw new Error(`Plugin entrypoint does not exist: ${entrypoint}`, { cause: error });
  });
  const resolvedRelativePath = relative(root, resolvedEntrypoint);
  if (!resolvedRelativePath || resolvedRelativePath === ".." || resolvedRelativePath.startsWith(`..${sep}`) || isAbsolute(resolvedRelativePath)) {
    throw new Error("Plugin metafac.entrypoint must resolve within the package directory");
  }
  if (!(await stat(resolvedEntrypoint)).isFile()) throw new Error(`Plugin entrypoint is not a file: ${entrypoint}`);
  if (extname(resolvedEntrypoint) !== ".mjs" && (extname(resolvedEntrypoint) !== ".js" || manifest.type !== "module")) {
    throw new Error("Plugin entrypoint must be an ES module (.mjs or .js in a type:module package)");
  }

  let imported: { default?: unknown };
  try {
    // The entrypoint is package-selected at runtime; static import cannot validate third-party packages.
    imported = await import(pathToFileURL(resolvedEntrypoint).href);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Plugin entrypoint '${entrypoint}' could not be imported: ${detail}`, { cause: error });
  }
  const plugin = validatePluginDefinition(name, imported.default);
  if (plugin.apiVersion !== metafac.apiVersion) throw new Error("Plugin default export API version does not match package metafac.apiVersion");
  assertAggregateMetadata(declaredEffects, declaredCredentials, declaredTools, plugin);
  return { name, version, apiVersion: metafac.apiVersion, entrypoint, plugin };
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Plugin ${field} must be a non-empty string`);
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`Plugin ${field} must be an array of non-empty strings`);
  }
  if (new Set(value).size !== value.length) throw new Error(`Plugin ${field} must not contain duplicate values`);
  return value;
}

function assertAggregateMetadata(effects: string[], credentials: string[], tools: string[], plugin: ValidatedPlugin): void {
  const matches = (declared: string[], actual: string[]) =>
    declared.length === actual.length && declared.every((value) => actual.includes(value));
  const actualEffects = [...new Set(plugin.entries.flatMap((entry) => entry.description.effects))].sort();
  const actualCredentials = [...new Set(plugin.entries.flatMap((entry) => entry.description.credentials))].sort();
  const actualTools = [...new Set(plugin.entries.flatMap((entry) => entry.description.requiredTools))].sort();
  if (!matches(effects, actualEffects)) throw new Error("Plugin metafac.effects does not match the union of entry descriptions");
  if (!matches(credentials, actualCredentials)) throw new Error("Plugin metafac.credentials does not match the union of entry descriptions");
  if (!matches(tools, actualTools)) throw new Error("Plugin metafac.requiredTools does not match the union of entry descriptions");
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Plugin ${field} must be an object`);
  return value as Record<string, unknown>;
}
