import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCapabilityRegistry, type CapabilityEntrypoint } from "../src/integrations/capability-registry.js";

const root = process.cwd();
const manifestPath = join(root, "api-reports/public-api-manifest.json");
const outputPath = join(root, "docs/reference/capability-registry.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
  formatVersion: number;
  entrypoints: CapabilityEntrypoint[];
};
if (manifest.formatVersion !== 1 || !Array.isArray(manifest.entrypoints)) {
  throw new Error("Public API manifest has an unsupported or malformed format");
}
const generated = `${JSON.stringify(createCapabilityRegistry(manifest.entrypoints), null, 2)}\n`;
if (process.argv.includes("--check")) {
  const current = await readFile(outputPath, "utf8").catch(() => "");
  if (current !== generated) throw new Error("Capability registry is stale; run pnpm capability:registry");
} else {
  await writeFile(outputPath, generated);
}
