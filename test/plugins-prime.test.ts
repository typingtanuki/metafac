import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { z } from "zod";
import { addTrustGrants } from "../src/plugins/state.js";
import { buildPrimeReport, PRIME_TOOL_GUIDANCE, renderPrimeJson, renderPrimeMarkdown } from "../src/plugins/prime.js";
import type { PrimeReport } from "../src/plugins/prime.js";

const tempRoot = await mkdtemp(join(tmpdir(), "metafac-plugin-prime-"));
after(() => rm(tempRoot, { recursive: true, force: true }));
const projectDirectory = join(tempRoot, "project");
const stateDirectory = join(projectDirectory, ".metafac", "plugins");
const trustFilePath = join(tempRoot, "config", "trust.json");
const trustedAlpha = "@acme/metafac-plugin-alpha";
const trustedBeta = "@acme/metafac-plugin-beta";
const untrustedName = "@acme/metafac-plugin-untrusted";
const brokenName = "@acme/metafac-plugin-broken";
const incompatibleName = "@acme/metafac-plugin-future";
const zodUrl = import.meta.resolve("zod");
const integrity = (seed: number) => `sha512-${Buffer.alloc(64, seed).toString("base64")}`;

async function installFixtureMetadata(): Promise<void> {
  await mkdir(projectDirectory);
  const plugins = [
    { name: trustedAlpha, integrity: integrity(1), apiVersion: 2, source: createPluginModule("Alpha", true) },
    { name: trustedBeta, integrity: integrity(2), apiVersion: 2, source: createPluginModule("Beta", true) },
    { name: brokenName, integrity: integrity(5), apiVersion: 2, source: "throw new Error('trusted descriptor error must not leak');\n" },
    { name: untrustedName, integrity: integrity(3), apiVersion: 2, source: "throw new Error('untrusted plugin must not load');\n" },
    { name: incompatibleName, integrity: integrity(4), apiVersion: 3, source: "throw new Error('incompatible plugin must not load');\n" },
  ];
  const dependencies: Record<string, string> = {};
  const lockPackages: Record<string, { version: string; integrity: string }> = {
    "": { version: "1.0.0", integrity: integrity(0) },
  };
  const grants: Array<{ packageName: string; version: string; integrity: string }> = [];

  for (const plugin of plugins) {
    const packageDirectory = join(stateDirectory, "node_modules", ...plugin.name.split("/"));
    await mkdir(packageDirectory, { recursive: true });
    dependencies[plugin.name] = "1.0.0";
    lockPackages[`node_modules/${plugin.name}`] = { version: "1.0.0", integrity: plugin.integrity };
    await writeFile(join(packageDirectory, "package.json"), JSON.stringify({
      name: plugin.name,
      version: "1.0.0",
      type: "module",
      metafac: { apiVersion: plugin.apiVersion, entrypoint: "./index.js", effects: ["read-only"], credentials: [], requiredTools: [] },
    }));
    await writeFile(join(packageDirectory, "index.js"), plugin.source);
    if (plugin.name !== untrustedName) grants.push({ packageName: plugin.name, version: "1.0.0", integrity: plugin.integrity });
  }

  await writeFile(join(stateDirectory, "package.json"), JSON.stringify({ name: "metafac-plugin-set", version: "1.0.0", private: true, dependencies }));
  await writeFile(join(stateDirectory, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: lockPackages }));
  await addTrustGrants(trustFilePath, grants);
}

function createPluginModule(label: string, includeCheck: boolean): string {
  const checks = includeCheck ? `checks: [{
    id: "is-valid",
    inputSchema,
    contextSchema,
    describe: () => makeDescription("${label} check"),
    evaluate() { throw new Error("check evaluator must never run during prime"); }
  }],` : "";
  return `
import { z } from ${JSON.stringify(zodUrl)};
const inputSchema = z.strictObject({ value: z.string().describe("Text value to analyze.") }).describe("Text-operation inputs.");
const contextSchema = z.strictObject({ model: z.enum(["fast", "accurate"]).describe("Preferred model for this operation.") }).describe("Runtime settings supplied by the caller.");
let descriptionCalls = 0;
const makeDescription = (title) => {
  descriptionCalls++;
  return {
    title: title + " " + descriptionCalls,
    summary: "Select this capability for a bounded text operation.",
    description: "Reads the provided value and returns a small structured result.",
    resultSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
    effects: ["read-only"], credentials: [], requiredTools: [],
    examples: [{ input: { value: "example" }, context: { model: "fast" }, result: { ok: true } }],
    docsUrl: "https://example.test/plugin-docs"
  };
};
export default {
  apiVersion: 2,
  steps: [{
    id: "shared",
    inputSchema,
    contextSchema,
    describe: () => makeDescription("${label} step"),
    run() { throw new Error("step operation must never run during prime"); }
  }],
  ${checks}
};
`;
}

test("prime describes only trusted compatible plugins and never invokes operations", async () => {
  await installFixtureMetadata();
  const report = await buildPrimeReport({ projectDirectory, trustFilePath });

  assert.deepEqual(report.plugins.map((plugin) => plugin.packageName), [trustedAlpha, trustedBeta]);
  assert.deepEqual(report.plugins[0].entries.map((entry) => entry.id), [
    `${trustedAlpha}#is-valid`,
    `${trustedAlpha}#shared`,
  ]);
  assert.equal(report.plugins[0].entries[1].description.title, "Alpha step 1");
  assert.equal(report.plugins[0].entries[0].kind, "check");
  assert.match(report.plugins[0].entries[1].invocation, /validateInput\(\).*validateContext\(\).*authorize.*invoke\(\).*validateResult\(\)/);
  assert.deepEqual(report.omitted.map(({ packageName, reasons }) => ({ packageName, reasons })), [
    { packageName: brokenName, reasons: ["trusted package descriptors could not be validated"] },
    { packageName: incompatibleName, reasons: ["Metafac API version 3 is unsupported"] },
    { packageName: untrustedName, reasons: ["not trusted by the current user"] },
  ]);

  const markdown = renderPrimeMarkdown(report);
  assert.match(markdown, /caller-owned workflow composition/);
  assert.match(markdown, /docs\/reference\/capabilities\.md/u);
  assert.match(markdown, /does not wire tools or grant authorization/u);
  assert.match(markdown, /Alpha step 1/);
  assert.match(markdown, /Input: `object/);
  assert.match(markdown, /Text\\-operation inputs/);
  assert.match(markdown, /Text value to analyze/);
  assert.match(markdown, /Preferred model for this operation/);
  assert.match(markdown, /Runtime settings supplied by the caller/);
  assert.match(markdown, /Context requirements: `object/);
  assert.match(markdown, /Omitted plugins/);
  assert.match(markdown, /not trusted by the current user/);
  assert.doesNotMatch(markdown, /untrusted plugin must not load|incompatible plugin must not load|trusted descriptor error must not leak/);

  const json = JSON.parse(renderPrimeJson(report)) as PrimeReport;
  assert.equal(json.toolGuidance, PRIME_TOOL_GUIDANCE);
  assert.equal(json.plugins[0].entries[0].description.examples?.length, 1);
  assert.deepEqual(report.plugins[0].entries[1].description.inputSchema, z.toJSONSchema(z.strictObject({ value: z.string().describe("Text value to analyze.") }).describe("Text-operation inputs."), { io: "input" }));
  assert.deepEqual(report.plugins[0].entries[1].description.contextSchema, z.toJSONSchema(z.strictObject({ model: z.enum(["fast", "accurate"]).describe("Preferred model for this operation.") }).describe("Runtime settings supplied by the caller."), { io: "input" }));

  const nextReport = await buildPrimeReport({ projectDirectory, trustFilePath });
  assert.equal(nextReport.plugins[0].entries[1].description.title, "Alpha step 3");
});

test("prime renderers reject context that would exceed output bounds", () => {
  const description = {
    title: "Large capability",
    summary: "A bounded description.",
    description: "x".repeat(4000),
    inputSchema: { type: "string" },
    contextSchema: { type: "object", additionalProperties: false },
    resultSchema: { type: "string" },
    effects: ["read-only"] as const,
    credentials: [],
    requiredTools: [],
  };
  const markdownReport: PrimeReport = {
    apiVersion: 2,
    toolGuidance: PRIME_TOOL_GUIDANCE,
    omitted: [],
    plugins: [{
      packageName: trustedAlpha,
      version: "1.0.0",
      apiVersion: 2,
      entries: Array.from({ length: 140 }, (_, index) => ({ id: `${trustedAlpha}#entry-${index}`, kind: "step" as const, invocation: "validate and invoke", description })),
    }],
  };
  const jsonReport: PrimeReport = {
    ...markdownReport,
    plugins: [{ ...markdownReport.plugins[0], entries: Array.from({ length: 300 }, (_, index) => ({
      id: `${trustedAlpha}#entry-${index}`,
      kind: "step" as const,
      invocation: "validate and invoke",
      description: { ...description, description: "y".repeat(4000) },
    })) }],
  };

  assert.throws(() => renderPrimeMarkdown(markdownReport), /128-KiB safety limit|131072-byte safety limit/);
  assert.throws(() => renderPrimeJson(jsonReport), /1048576-byte safety limit/);
});
