import { SUPPORTED_METAFAC_PLUGIN_API_VERSIONS } from "./types.js";
import type { MetafacPackageMetadata, PluginEffect } from "./types.js";
import { isSha512Integrity } from "./state.js";
import { parseCanonicalPluginSpec, validateStablePluginVersion } from "./spec.js";
import type { NpmCommandRunner } from "./npm.js";

export type RegistryPluginSummary = {
  packageName: string;
  version: string;
  integrity: string;
  author?: string;
  maintainers: readonly string[];
  description?: string;
  repository?: string;
  publishedAt?: string;
  deprecated?: string;
  provenance: "attestation-present" | "not-reported";
  metafac: MetafacPackageMetadata;
};

const supportedEffects = new Set<PluginEffect>(["read-only", "local-execution", "local-write", "network-read", "remote-write", "operation-dependent"]);

export async function resolveRegistryPlugin(spec: string, projectDirectory: string, runNpm: NpmCommandRunner): Promise<RegistryPluginSummary> {
  const requested = parseCanonicalPluginSpec(spec);
  const packageSpec = requested.version ? `${requested.name}@${requested.version}` : requested.name;
  const { stdout } = await runNpm(["view", packageSpec, "--json"], projectDirectory);
  let value: unknown;
  try { value = JSON.parse(stdout) as unknown; }
  catch (error) { throw new Error(`npm returned invalid package metadata for ${packageSpec}`, { cause: error }); }
  const registry = asRecord(value, `npm metadata for ${packageSpec}`);
  if (registry.name !== requested.name) throw new Error(`npm resolved '${packageSpec}' to unexpected package '${String(registry.name)}'`);
  const version = requireString(registry.version, `npm package ${requested.name} version`);
  validateStablePluginVersion(version);
  if (requested.version && version !== requested.version) throw new Error(`npm returned ${requested.name}@${version}, not requested version ${requested.version}`);
  const dist = asRecord(registry.dist, `npm package ${requested.name} dist`);
  if (!isSha512Integrity(dist.integrity)) throw new Error(`npm package ${requested.name}@${version} has no valid SHA-512 integrity`);
  const metafac = parseMetafacMetadata(registry.metafac, requested.name);
  const author = personName(registry.author);
  const maintainers = Array.isArray(registry.maintainers) ? registry.maintainers.map(personName).filter((name): name is string => name !== undefined) : [];
  const repository = repositoryUrl(registry.repository);
  const times = registry.time && typeof registry.time === "object" && !Array.isArray(registry.time)
    ? registry.time as Record<string, unknown>
    : {};
  return {
    packageName: requested.name,
    version,
    integrity: dist.integrity,
    ...(author ? { author } : {}),
    maintainers,
    ...(typeof registry.description === "string" ? { description: registry.description } : {}),
    ...(repository ? { repository } : {}),
    ...(typeof times[version] === "string" ? { publishedAt: times[version] as string } : {}),
    ...(typeof registry.deprecated === "string" ? { deprecated: registry.deprecated } : {}),
    provenance: hasProvenanceAttestation(dist.attestations) ? "attestation-present" : "not-reported",
    metafac,
  };
}

function parseMetafacMetadata(value: unknown, packageName: string): MetafacPackageMetadata {
  const metadata = asRecord(value, `npm package ${packageName} metafac metadata`);
  if (!Number.isInteger(metadata.apiVersion) || !SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.includes(metadata.apiVersion as (typeof SUPPORTED_METAFAC_PLUGIN_API_VERSIONS)[number])) {
    throw new Error(`npm package ${packageName} declares unsupported Metafac API version '${String(metadata.apiVersion)}'; this host supports ${SUPPORTED_METAFAC_PLUGIN_API_VERSIONS.join(", ")}`);
  }
  const entrypoint = requireString(metadata.entrypoint, `npm package ${packageName} entrypoint`);
  if (!entrypoint.startsWith("./") || entrypoint.split(/[\\/]/u).includes("..")) throw new Error(`npm package ${packageName} has an unsafe Metafac entrypoint`);
  const declaredEffects = stringArray(metadata.effects, `npm package ${packageName} effects`);
  if (declaredEffects.length === 0 || declaredEffects.some((effect) => !supportedEffects.has(effect as PluginEffect))) {
    throw new Error(`npm package ${packageName} must declare supported effects; unknown effects may be side-effecting`);
  }
  const credentials = stringArray(metadata.credentials, `npm package ${packageName} credentials`);
  const requiredTools = stringArray(metadata.requiredTools, `npm package ${packageName} required tools`);
  return { apiVersion: metadata.apiVersion as number, entrypoint, effects: declaredEffects as PluginEffect[], credentials, requiredTools };
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || (value as unknown[]).some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`npm metadata ${field} must be an array of non-empty strings; missing effect/requirement declarations are potentially side-effecting`);
  }
  const values = value as string[];
  if (new Set(values).size !== values.length) throw new Error(`npm metadata ${field} contains duplicate values`);
  return values;
}

function personName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const name = (value as Record<string, unknown>).name;
  return typeof name === "string" ? name : undefined;
}

function repositoryUrl(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const url = (value as Record<string, unknown>).url;
  return typeof url === "string" ? url : undefined;
}

function hasProvenanceAttestation(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const attestation = (value as Record<string, unknown>).provenance;
  return Boolean(attestation && typeof attestation === "object" && !Array.isArray(attestation));
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
