import { rm, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { addTrustGrants, commitManagedPluginState, defaultTrustFilePath, hasTrustGrant, readManagedPluginState, readTrustGrants, stageManagedPluginState } from "./state.js";
import type { InstalledPlugin, PluginTrustGrant } from "./state.js";
import { runNpm as runNpmCommand } from "./npm.js";
import type { NpmCommandRunner } from "./npm.js";
import { resolveRegistryPlugin } from "./registry.js";
import type { RegistryPluginSummary } from "./registry.js";
import { parseCanonicalPluginSpec, validateCanonicalPackageName } from "./spec.js";

export type PluginManagerOptions = {
  projectDirectory?: string;
  trustFilePath?: string;
  runNpm?: NpmCommandRunner;
  confirmTrust?: (summary: RegistryPluginSummary) => Promise<boolean>;
  print?: (message: string) => void;
};

export async function listPlugins(options: PluginManagerOptions = {}): Promise<InstalledPlugin[]> {
  const projectDirectory = await projectPath(options.projectDirectory);
  const trustFilePath = options.trustFilePath ?? defaultTrustFilePath();
  const state = await readManagedPluginState(projectDirectory, trustFilePath);
  return state?.plugins ?? [];
}

export async function installPlugin(spec: string, options: PluginManagerOptions = {}): Promise<void> {
  const projectDirectory = await projectPath(options.projectDirectory);
  const trustFilePath = options.trustFilePath ?? defaultTrustFilePath();
  const runNpm = options.runNpm ?? runNpmCommand;
  const print = options.print ?? console.log;
  const requested = parseCanonicalPluginSpec(spec);
  const state = await readManagedPluginState(projectDirectory, trustFilePath);
  const installed = state?.plugins.find((plugin) => plugin.packageName === requested.name);
  if (installed) {
    if (requested.version && requested.version !== installed.version) throw new Error(`${requested.name} is already installed; use 'metafac update --plugins' to change its version`);
    const grants = await readTrustGrants(trustFilePath);
    if (hasTrustGrant(grants, grantFromPlugin(installed))) {
      print(`${installed.packageName}@${installed.version} is already installed and trusted`);
      return;
    }
    const existingSummary = await resolveRegistryPlugin(`${installed.packageName}@${installed.version}`, projectDirectory, runNpm);
    if (existingSummary.integrity !== installed.integrity) throw new Error(`${installed.packageName}@${installed.version} integrity changed; use 'metafac update --plugins' to review the replacement`);
    await requireTrust(existingSummary, options);
    await addTrustGrants(trustFilePath, [grantFromSummary(existingSummary)]);
    print(`${installed.packageName}@${installed.version} is now trusted; package files were unchanged`);
    return;
  }

  const summary = await resolveRegistryPlugin(spec, projectDirectory, runNpm);
  const grants = await readTrustGrants(trustFilePath);
  if (!hasTrustGrant(grants, grantFromSummary(summary))) {
    await requireTrust(summary, options);
    await addTrustGrants(trustFilePath, [grantFromSummary(summary)]);
  }
  const dependencies = { ...(state?.dependencies ?? {}), [summary.packageName]: summary.version };
  print("Installing plugin and runtime dependencies with npm lifecycle scripts disabled");
  await installDependencySet(projectDirectory, dependencies, [summary], runNpm);
  print(`Installed ${summary.packageName}@${summary.version}`);
}

export async function updatePlugins(options: PluginManagerOptions = {}): Promise<void> {
  const projectDirectory = await projectPath(options.projectDirectory);
  const trustFilePath = options.trustFilePath ?? defaultTrustFilePath();
  const runNpm = options.runNpm ?? runNpmCommand;
  const print = options.print ?? console.log;
  const state = await readManagedPluginState(projectDirectory, trustFilePath);
  if (!state?.plugins.length) {
    print("No Metafac plugins are installed");
    return;
  }

  const candidates: RegistryPluginSummary[] = [];
  for (const plugin of state.plugins) {
    const candidate = await resolveRegistryPlugin(plugin.packageName, projectDirectory, runNpm);
    if (candidate.version !== plugin.version || candidate.integrity !== plugin.integrity) candidates.push(candidate);
  }
  if (candidates.length === 0) {
    print("All Metafac plugins are up to date");
    return;
  }

  print("Plugin update plan:");
  for (const candidate of candidates) {
    const current = state.plugins.find((plugin) => plugin.packageName === candidate.packageName)!;
    print(`  ${candidate.packageName}: ${current.version} (${current.integrity}) -> ${candidate.version} (${candidate.integrity})`);
    print(formatTrustSummary(candidate));
  }
  const currentGrants = await readTrustGrants(trustFilePath);
  const newGrants: PluginTrustGrant[] = [];
  for (const candidate of candidates) {
    if (hasTrustGrant(currentGrants, grantFromSummary(candidate))) continue;
    await requireTrust(candidate, options, false);
    newGrants.push(grantFromSummary(candidate));
  }
  if (newGrants.length) await addTrustGrants(trustFilePath, newGrants);

  const dependencies = { ...state.dependencies };
  for (const candidate of candidates) dependencies[candidate.packageName] = candidate.version;
  print("Applying approved plugin updates with npm lifecycle scripts disabled");
  await installDependencySet(projectDirectory, dependencies, candidates, runNpm);
  print(`Updated ${candidates.length} Metafac plugin(s)`);
}

export async function removePlugin(packageName: string, options: PluginManagerOptions = {}): Promise<void> {
  validateCanonicalPackageName(packageName);
  const projectDirectory = await projectPath(options.projectDirectory);
  const trustFilePath = options.trustFilePath ?? defaultTrustFilePath();
  const runNpm = options.runNpm ?? runNpmCommand;
  const print = options.print ?? console.log;
  const state = await readManagedPluginState(projectDirectory, trustFilePath);
  if (!state?.dependencies[packageName]) {
    print(`${packageName} is not installed`);
    return;
  }

  const dependencies = { ...state.dependencies };
  delete dependencies[packageName];
  if (Object.keys(dependencies).length === 0) {
    await commitManagedPluginState(state.stateDirectory);
  } else {
    const staged = await stageManagedPluginState(projectDirectory, dependencies, runNpm);
    await commitManagedPluginState(staged.stateDirectory, staged.stageDirectory);
  }
  print(`Removed ${packageName}`);
}


async function installDependencySet(
  projectDirectory: string,
  dependencies: Record<string, string>,
  expected: readonly RegistryPluginSummary[],
  runNpm: NpmCommandRunner,
): Promise<void> {
  const staged = await stageManagedPluginState(projectDirectory, dependencies, runNpm);
  try {
    const stagedPlugins = staged.plugins;
    for (const summary of expected) {
      const plugin = stagedPlugins.find((item) => item.packageName === summary.packageName);
      if (!plugin || plugin.version !== summary.version || plugin.integrity !== summary.integrity || !metadataMatches(plugin, summary)) {
        throw new Error(`Installed package ${summary.packageName}@${summary.version} does not match the reviewed registry metadata`);
      }
    }
    await commitManagedPluginState(staged.stateDirectory, staged.stageDirectory);
  } catch (error) {
    await discardStage(staged.stageDirectory);
    throw error;
  }
}

async function discardStage(stageDirectory: string): Promise<void> {
  await rm(stageDirectory, { recursive: true, force: true });
}

function metadataMatches(plugin: InstalledPlugin, summary: RegistryPluginSummary): boolean {
  const sorted = (values: readonly string[]) => [...values].sort();
  return plugin.apiVersion === summary.metafac.apiVersion
    && JSON.stringify(sorted(plugin.effects)) === JSON.stringify(sorted(summary.metafac.effects))
    && JSON.stringify(sorted(plugin.credentials)) === JSON.stringify(sorted(summary.metafac.credentials))
    && JSON.stringify(sorted(plugin.requiredTools)) === JSON.stringify(sorted(summary.metafac.requiredTools));
}

async function requireTrust(summary: RegistryPluginSummary, options: PluginManagerOptions, showSummary = true): Promise<void> {
  if (showSummary) (options.print ?? console.log)(formatTrustSummary(summary));
  if (!options.confirmTrust) throw new Error("Explicit trust confirmation is required; use an interactive terminal or the explicit --trust flag");
  if (!(await options.confirmTrust(summary))) throw new Error(`Trust declined for ${summary.packageName}@${summary.version}; no plugin package state was changed`);
}

function formatTrustSummary(summary: RegistryPluginSummary): string {
  const author = summary.author ? `\n  Author: ${singleLine(summary.author, 160)}` : "";
  const maintainers = summary.maintainers.length ? `\n  Maintainers: ${summary.maintainers.map((item) => singleLine(item, 80)).join(", ")}` : "\n  Maintainers: unknown";
  const description = summary.description ? `\n  Description: ${singleLine(summary.description, 240)}` : "";
  const credentials = summary.metafac.credentials.length ? summary.metafac.credentials.map((item) => singleLine(item, 160)).join(", ") : "none";
  const requiredTools = summary.metafac.requiredTools.length ? summary.metafac.requiredTools.map((item) => singleLine(item, 160)).join(", ") : "none";
  const repository = summary.repository ? `\n  Repository: ${singleLine(summary.repository, 240)}` : "\n  Repository: unknown";
  const publication = summary.publishedAt ? `\n  Published: ${singleLine(summary.publishedAt, 80)}` : "\n  Published: unknown";
  const provenance = summary.provenance === "attestation-present" ? "attestation metadata present; not verified" : "not reported";
  const deprecated = summary.deprecated ? `\n  Deprecated: ${singleLine(summary.deprecated, 240)}` : "";
  return `Package: ${summary.packageName}\n  Version: ${summary.version}\n  Integrity: ${summary.integrity}${author}${maintainers}${description}${repository}${publication}\n  Provenance: ${provenance}${deprecated}\n  API version: ${summary.metafac.apiVersion}\n  Effects: ${summary.metafac.effects.join(", ")}\n  Credentials: ${credentials}\n  Required tools: ${requiredTools}`;
}

function singleLine(value: string, limit: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").slice(0, limit);
}

function grantFromSummary(summary: RegistryPluginSummary): PluginTrustGrant {
  return { packageName: summary.packageName, version: summary.version, integrity: summary.integrity };
}

function grantFromPlugin(plugin: InstalledPlugin): PluginTrustGrant {
  return { packageName: plugin.packageName, version: plugin.version, integrity: plugin.integrity };
}

async function projectPath(path: string | undefined): Promise<string> {
  const resolved = resolve(path ?? process.cwd());
  return realpath(resolved);
}
