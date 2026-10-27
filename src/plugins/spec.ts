import semver from "semver";
import validateNpmPackageName from "validate-npm-package-name";

export type CanonicalPluginSpec = { name: string; version?: string };

export function validateCanonicalPackageName(name: string): void {
  const result = validateNpmPackageName(name);
  if (!result.validForNewPackages) {
    const reasons = [...(result.errors ?? []), ...(result.warnings ?? [])].join("; ");
    throw new Error(`Plugin package name '${name}' is not a canonical npm name${reasons ? `: ${reasons}` : ""}`);
  }
}

export function validateStablePluginVersion(version: string): void {
  if (semver.valid(version) !== version || semver.prerelease(version) !== null) {
    throw new Error(`Plugin package version '${version}' must be an exact stable semantic version`);
  }
}

/** Parse only canonical npm package names with an optional exact stable version. */
export function parseCanonicalPluginSpec(spec: string): CanonicalPluginSpec {
  if (typeof spec !== "string" || !spec || spec.trim() !== spec || /\s/u.test(spec)) {
    throw new Error("Plugin spec must be a canonical npm package name with an optional exact version");
  }
  const separator = spec.lastIndexOf("@");
  const hasVersion = separator > (spec.startsWith("@") ? spec.indexOf("/") : 0);
  const name = hasVersion ? spec.slice(0, separator) : spec;
  const version = hasVersion ? spec.slice(separator + 1) : undefined;
  validateCanonicalPackageName(name);
  if (version !== undefined) validateStablePluginVersion(version);
  return version === undefined ? { name } : { name, version };
}
