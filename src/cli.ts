#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { installPlugin, listPlugins, removePlugin, updatePlugins } from "./plugins/manager.js";
import type { RegistryPluginSummary } from "./plugins/registry.js";
import { resolveRegistryPlugin } from "./plugins/registry.js";
import { runNpm } from "./plugins/npm.js";
import { buildPrimeReport, renderPrimeJson, renderPrimeMarkdown } from "./plugins/prime.js";
import { findRepositoryRoot, initializeRepository, inspectAgentInstructionDrift, type AgentInstructionConvention } from "./cli/init.js";
const usage = `Usage: metafac <command>

Commands:
  init [--agent codex|claude|cursor] [--check]
  install <canonical-package-name[@exact-version]> [--trust]
  discover <canonical-package-name[@exact-version]>
  list
  update --plugins [--trust]
  remove <canonical-package-name>
  prime [--json]

Without --trust, install and update ask for explicit confirmation after showing package identity, version, integrity, publisher, effects, credentials, and runtime requirements.`;

try {
  await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`metafac: ${message.replace(/[\u0000-\u001f\u007f]/gu, " ")}`);
  process.exitCode = 1;
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  const projectDirectory = resolveProjectDirectory(process.cwd());

  if (command === "--version" || command === "-v") {
    if (rest.length) throw new Error(`--version accepts no arguments\n\n${usage}`);
    const packageManifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
    if (typeof packageManifest.version !== "string") throw new Error("Metafac package version is unavailable");
    const executable = process.argv[1];
    if (!executable) throw new Error("Metafac executable path is unavailable");
    const digest = createHash("sha256").update(await readFile(resolve(executable))).digest("hex");
    console.log(`metafac ${packageManifest.version} (entrypoint sha256:${digest})`);
    return;
  }

  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }

  if (command === "init") {
    const agentFlag = rest.indexOf("--agent");
    let agent: AgentInstructionConvention = "codex";
    if (agentFlag !== -1) {
      const selected = rest[agentFlag + 1];
      if (selected !== "codex" && selected !== "claude" && selected !== "cursor") throw new Error("init --agent requires codex, claude, or cursor");
      agent = selected;
      rest.splice(agentFlag, 2);
    }
    if (rest.length === 1 && rest[0] === "--check") {
      const repositoryPath = await findRepositoryRoot(process.cwd());
      const drift = await inspectAgentInstructionDrift(repositoryPath, agent);
      console.log(`${drift.status}: ${drift.path}${drift.reason ? ` — ${drift.reason}` : ""}`);
      if (drift.status !== "current") process.exitCode = 1;
      return;
    }
    if (rest.length) throw new Error(`init accepts --agent <codex|claude|cursor> and optional --check\n\n${usage}`);
    const result = await initializeRepository({ agent });
    console.log(`Initialized ${result.agent} guidance in ${result.repositoryPath}; installed skills: ${result.skills.join(", ")}${result.dependencyInstalled ? "; metafac local dev dependency ensured" : ""}.`);
    return;
  }

  if (command === "prime") {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--json")) throw new Error(`prime accepts only the optional --json flag\n\n${usage}`);
    const report = await buildPrimeReport({ projectDirectory });
    const output = rest[0] === "--json" ? renderPrimeJson(report) : renderPrimeMarkdown(report);
    process.stdout.write(`${output}\n`);
    return;
  }

  if (command === "discover") {
    if (rest.length !== 1) throw new Error(`discover requires one canonical package name\n\n${usage}`);
    const plugin = await resolveRegistryPlugin(rest[0]!, projectDirectory, runNpm);
    printDiscovery(plugin);
    return;
  }

  if (command === "install") {
    const trust = takeTrustFlag(rest);
    if (rest.length !== 1) throw new Error(`install requires one canonical package name\n\n${usage}`);
    await installPlugin(rest[0], { projectDirectory, confirmTrust: trust ? async () => true : promptTrust });
    return;
  }

  if (command === "list") {
    if (rest.length) throw new Error(`list accepts no arguments\n\n${usage}`);
    const plugins = await listPlugins({ projectDirectory });
    if (!plugins.length) {
      console.log("No Metafac plugins are installed");
      return;
    }
    for (const plugin of plugins) {
      console.log(`${plugin.packageName}@${plugin.version}`);
      console.log(`  API: ${plugin.apiVersion} (${plugin.compatible ? "compatible" : "incompatible"})`);
      console.log(`  Trust: ${plugin.trusted ? "trusted" : "not trusted"}`);
      console.log(`  Integrity: ${plugin.integrity}`);
      console.log(`  Effects: ${plugin.effects.join(", ")}`);
      console.log(`  Credentials: ${plugin.credentials.length ? displayList(plugin.credentials) : "none"}`);
      console.log(`  Required tools: ${plugin.requiredTools.length ? displayList(plugin.requiredTools) : "none"}`);
    }
    return;
  }

  if (command === "update") {
    const trust = takeTrustFlag(rest);
    if (rest.length !== 1 || rest[0] !== "--plugins") throw new Error(`update requires --plugins\n\n${usage}`);
    await updatePlugins({ projectDirectory, confirmTrust: trust ? async () => true : promptTrust });
    return;
  }

  if (command === "remove") {
    if (rest.length !== 1) throw new Error(`remove requires one canonical package name\n\n${usage}`);
    await removePlugin(rest[0], { projectDirectory });
    return;
  }

  throw new Error(`Unknown command '${command}'\n\n${usage}`);
}

function resolveProjectDirectory(cwd: string): string {
  const resolved = resolve(cwd);
  return basename(resolved) === ".metafac" ? dirname(resolved) : resolved;
}

function takeTrustFlag(args: string[]): boolean {
  const indices = args.flatMap((argument, index) => argument === "--trust" ? [index] : []);
  if (indices.length > 1) throw new Error("--trust may be supplied at most once");
  if (indices.length === 0) return false;
  args.splice(indices[0], 1);
  return true;
}
function displayList(values: readonly string[]): string {
  return values.map((value) => value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").slice(0, 160)).join(", ");
}

async function promptTrust(summary: RegistryPluginSummary): Promise<boolean> {
  return confirm(`Trust ${summary.packageName}@${summary.version} and install/update this package?`);
}

function printDiscovery(plugin: RegistryPluginSummary): void {
  const repository = plugin.repository ? displayMetadata(plugin.repository, 240) : "unknown";
  const published = plugin.publishedAt ? displayMetadata(plugin.publishedAt, 80) : "unknown";
  const maintainers = plugin.maintainers.length ? plugin.maintainers.map((value) => displayMetadata(value, 80)).join(", ") : "unknown";
  const provenance = plugin.provenance === "attestation-present" ? "attestation metadata present; not verified" : "not reported";
  console.log([
    `Catalog metadata for ${plugin.packageName}@${plugin.version} (informational; not trusted or installed)`,
    `Description: ${plugin.description ? displayMetadata(plugin.description, 240) : "none"}`,
    `Repository: ${repository}`,
    `Published: ${published}`,
    `Maintainers: ${maintainers}`,
    `Integrity: ${displayMetadata(plugin.integrity, 128)}`,
    `Provenance: ${provenance}`,
    `Metafac API: ${plugin.metafac.apiVersion} (compatible)`,
    `Declared effects: ${plugin.metafac.effects.map((value) => displayMetadata(value, 120)).join(", ")}`,
    `Credentials: ${plugin.metafac.credentials.length ? plugin.metafac.credentials.map((value) => displayMetadata(value, 120)).join(", ") : "none"}`,
    `Required tools: ${plugin.metafac.requiredTools.length ? plugin.metafac.requiredTools.map((value) => displayMetadata(value, 120)).join(", ") : "none"}`,
    ...(plugin.deprecated ? [`Deprecated: ${displayMetadata(plugin.deprecated, 240)}`] : []),
    "Discovery does not grant trust; installation still requires compatibility validation and explicit authorization.",
  ].join("\n"));
}

function displayMetadata(value: string, limit: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").slice(0, limit);
}
