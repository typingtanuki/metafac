import { Buffer } from "node:buffer";
import { validatePluginPackage } from "./package.js";
import { listPlugins } from "./manager.js";
import type { PluginManagerOptions } from "./manager.js";
import type { PluginEntryDescription, ValidatedPluginEntry } from "./types.js";

const MAX_MARKDOWN_BYTES = 128 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;

export const PRIME_TOOL_GUIDANCE = [
  "Metafac provides bounded utilities and caller-owned workflow composition; it does not select or execute a default workflow.",
  "Use the installed Metafac package's docs/reference/capabilities.md to select built-in utilities, and docs/reference/library-api.md for exact exported types and tool schemas. The generated docs/reference/capability-registry.json lists public entrypoints and declared agent-tool contracts; it does not wire tools or grant authorization.",
  "For this repository, run `pnpm check:fast` for tests, lint, and offline fixture/grader checks (no model requests); `pnpm check:ci` adds typecheck, build, package/API/CLI, and documentation gates. CI reports fixture verification separately from model-backed evidence.",
  "This report lists installed, user-trusted plugin entries only. An empty plugin list means no such plugin entries are available; it says nothing about built-in utilities or host-wired tools.",
  "Use `metafac --version` to identify the CLI package version and entrypoint SHA-256. Use `metafac --help` to check supported commands; linked development installs can point at an older build.",
  "Plugin descriptions communicate capability metadata, not authorization. A host must explicitly wire operations, validate schemas, and authorize every effect independently.",
].join("\n");

export type PrimePluginEntry = {
  id: string;
  kind: "step" | "check";
  invocation: string;
  description: PluginEntryDescription;
};

export type PrimePlugin = {
  packageName: string;
  version: string;
  apiVersion: number;
  entries: PrimePluginEntry[];
};

export type OmittedPrimePlugin = {
  packageName: string;
  version: string;
  reasons: string[];
};

export type PrimeReport = {
  apiVersion: 2;
  toolGuidance: string;
  plugins: PrimePlugin[];
  omitted: OmittedPrimePlugin[];
};

export type PrimeOptions = Pick<PluginManagerOptions, "projectDirectory" | "trustFilePath">;

/** Load only trusted, compatible plugin descriptions; never invoke operation bodies. */
export async function buildPrimeReport(options: PrimeOptions = {}): Promise<PrimeReport> {
  const installed = await listPlugins(options);
  const report: PrimeReport = { apiVersion: 2, toolGuidance: PRIME_TOOL_GUIDANCE, plugins: [], omitted: [] };
  const entryIds = new Set<string>();

  for (const plugin of [...installed].sort((left, right) => left.packageName.localeCompare(right.packageName))) {
    const reasons: string[] = [];
    if (!plugin.trusted) reasons.push("not trusted by the current user");
    if (!plugin.compatible) reasons.push(`Metafac API version ${plugin.apiVersion} is unsupported`);
    if (reasons.length) {
      report.omitted.push({ packageName: plugin.packageName, version: plugin.version, reasons });
      continue;
    }

    try {
      const validated = await validatePluginPackage(plugin.packageDirectory, {
        expectedName: plugin.packageName,
        expectedVersion: plugin.version,
      });
      const entries = validated.plugin.entries.map(snapshotEntry).sort((left, right) => left.id.localeCompare(right.id));
      const duplicate = entries.find((entry) => entryIds.has(entry.id));
      if (duplicate) throw new Error(`duplicate namespaced plugin entry '${duplicate.id}'`);
      for (const entry of entries) entryIds.add(entry.id);
      report.plugins.push({ packageName: plugin.packageName, version: plugin.version, apiVersion: validated.apiVersion, entries });
    } catch {
      report.omitted.push({
        packageName: plugin.packageName,
        version: plugin.version,
        reasons: ["trusted package descriptors could not be validated"],
      });
    }
  }

  return report;
}

export function renderPrimeJson(report: PrimeReport): string {
  return boundedOutput(JSON.stringify(report, null, 2), MAX_JSON_BYTES, "JSON context");
}

export function renderPrimeMarkdown(report: PrimeReport): string {
  const lines = [
    "# Metafac tool philosophy",
    "",
    report.toolGuidance,
    "",
    "# Installed plugin capabilities",
    "",
  ];

  if (report.plugins.length === 0) lines.push("No trusted, API-compatible plugin entries are available.", "");
  for (const plugin of report.plugins) {
    lines.push(`## \`${inline(plugin.packageName)}@${inline(plugin.version)}\` (API ${plugin.apiVersion})`, "");
    for (const entry of plugin.entries) {
      const description = entry.description;
      lines.push(
        `### \`${inline(entry.id)}\` — ${entry.kind}`,
        "",
        `**${inline(description.title)}**`,
        "",
        `Purpose: ${inline(description.summary)}`,
        "",
        `Details: ${inline(description.description)}`,
        "",
        `Input: \`${inline(schemaShape(description.inputSchema))}\``,
        `Context requirements: \`${inline(schemaShape(description.contextSchema))}\``,
        `Result: \`${inline(schemaShape(description.resultSchema))}\``,
        `Effects: ${description.effects.join(", ")}`,
        `Required tools: ${formatList(description.requiredTools)}`,
        ...(description.docsUrl ? [`Documentation: \`${inline(description.docsUrl)}\``] : []),
        `Invocation: ${inline(entry.invocation)}`,
        "A host must validate input and context, authorize declared effects, and validate results; this command never invokes plugin operations.",
        "",
      );
    }
  }

  if (report.omitted.length) {
    lines.push("## Omitted plugins", "");
    for (const plugin of report.omitted) {
      lines.push(`- \`${inline(plugin.packageName)}@${inline(plugin.version)}\`: ${plugin.reasons.map(inline).join("; ")}`);
    }
    lines.push("");
  }

  return boundedOutput(lines.join("\n").trimEnd(), MAX_MARKDOWN_BYTES, "Markdown context");
}

function snapshotEntry(entry: ValidatedPluginEntry): PrimePluginEntry {
  const description = JSON.parse(JSON.stringify(entry.description)) as PluginEntryDescription;
  return {
    id: entry.id,
    kind: entry.kind,
    invocation: "Use validatePluginPackage() to resolve this package; call validateInput(), validateContext(), authorize declared effects, invoke(), then validateResult().",
    description,
  };
}

function schemaShape(value: unknown, depth = 0): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "any JSON value";
  const schema = value as Record<string, unknown>;
  const type = Array.isArray(schema.type)
    ? schema.type.filter((item): item is string => typeof item === "string").join(" | ")
    : typeof schema.type === "string" ? schema.type : undefined;
  const description = typeof schema.description === "string" && schema.description.trim()
    ? ` — ${schema.description.trim()}`
    : "";
  if (Array.isArray(schema.enum)) return `one of ${JSON.stringify(schema.enum.slice(0, 6))}${schema.enum.length > 6 ? ", …" : ""}${description}`;
  if (Object.hasOwn(schema, "const")) return `constant ${JSON.stringify(schema.const)}${description}`;
  if (schema.items && depth < 2) return `array of ${schemaShape(schema.items, depth + 1)}${description}`;

  const properties = schema.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    if (depth >= 2) return `${type ?? "object"}${description}`;
    const required = new Set(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : []);
    const entries = Object.entries(properties as Record<string, unknown>);
    const fields = entries.slice(0, 8).map(([name, property]) => `${name}${required.has(name) ? " (required)" : ""}: ${schemaShape(property, depth + 1)}`);
    if (entries.length > fields.length) fields.push(`${entries.length - fields.length} additional properties`);
    return `${type ?? "object"}${description} { ${fields.join(", ")} }`;
  }
  return `${type ?? "any JSON value"}${description}`;
}

function formatList(values: readonly string[]): string {
  return values.length ? values.map((value) => `\`${inline(value)}\``).join(", ") : "none";
}

function inline(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .slice(0, 1000)
    .replace(/([\\`*_{}\[\]()#+.!|>~-])/gu, "\\$1");
}

function boundedOutput(value: string, maxBytes: number, label: string): string {
  const bytes = Buffer.byteLength(value);
  if (bytes > maxBytes) throw new Error(`Generated ${label} exceeds the ${maxBytes}-byte safety limit; reduce the installed plugin set`);
  return value;
}
