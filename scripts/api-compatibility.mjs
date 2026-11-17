import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Extractor, ExtractorConfig } from "@microsoft/api-extractor";
import { assertPackageExports } from "./package-exports.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const reportDirectory = join(root, "api-reports");
const reportPath = join(reportDirectory, "public-api.api.md");
const manifestPath = join(reportDirectory, "public-api-manifest.json");

function collectPackageFiles(directory, files = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collectPackageFiles(path, files);
    else files.set(relative(root, path).split(sep).join("/"), 0);
  }
  return files;
}

function exportTarget(exportsMap, subpath, condition) {
  const exact = exportsMap[subpath];
  if (exact) return exact[condition].slice(2);
  const candidates = [];
  for (const [pattern, conditions] of Object.entries(exportsMap)) {
    const star = pattern.indexOf("*");
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    candidates.push({
      conditions,
      wildcardValue: subpath.slice(prefix.length, subpath.length - suffix.length),
      specificity: prefix.length + suffix.length,
    });
  }
  candidates.sort((left, right) => right.specificity - left.specificity);
  const match = candidates[0];
  if (match) return match.conditions[condition].replace("*", match.wildcardValue).slice(2);
  throw new Error(`No package export maps '${subpath}' to ${condition}`);
}

function createAlias(subpath) {
  const slug = subpath.replace(/^\.\//u, "").replace(/[^A-Za-z0-9_$]/gu, "_");
  const hash = createHash("sha256").update(subpath).digest("hex").slice(0, 8);
  return `api_${slug}_${hash}`;
}

function createApiEntryPoint(subpaths, exportsMap, entryPointPath) {
  return `${subpaths.map((subpath) => {
    const target = exportTarget(exportsMap, subpath, "import");
    const modulePath = join(root, target);
    const moduleSpecifier = relative(dirname(entryPointPath), modulePath).split(sep).join("/");
    const prefixedSpecifier = moduleSpecifier.startsWith(".") ? moduleSpecifier : `./${moduleSpecifier}`;
    return `export * as ${createAlias(subpath)} from ${JSON.stringify(prefixedSpecifier)};`;
  }).join("\n")}\n`;
}

function apiLineCounts(text) {
  const counts = new Map();
  for (const line of text.split(/\r?\n/u)) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

function lineDifference(source, target) {
  const remaining = apiLineCounts(target);
  const difference = [];
  for (const line of source.split(/\r?\n/u)) {
    const count = remaining.get(line) ?? 0;
    if (count > 0) remaining.set(line, count - 1);
    else if (line.trim()) difference.push(line);
  }
  return difference;
}

function isDeclarationLine(line) {
  const trimmed = line.trim();
  return trimmed.length > 0 &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/*") &&
    !trimmed.startsWith("*") &&
    !trimmed.startsWith("```") &&
    !trimmed.startsWith("#");
}

export function compareApiSnapshots(previous, current) {
  const previousSubpaths = new Set(previous.entrypoints.map(({ subpath }) => subpath));
  const currentSubpaths = new Set(current.entrypoints.map(({ subpath }) => subpath));
  const removedSubpaths = [...previousSubpaths].filter((subpath) => !currentSubpaths.has(subpath)).sort();
  const addedSubpaths = [...currentSubpaths].filter((subpath) => !previousSubpaths.has(subpath)).sort();
  const removedLines = lineDifference(previous.report, current.report);
  const addedLines = lineDifference(current.report, previous.report);
  return {
    changed: removedSubpaths.length > 0 || addedSubpaths.length > 0 || removedLines.length > 0 || addedLines.length > 0,
    removedSubpaths,
    addedSubpaths,
    removedLines,
    addedLines,
    potentiallyBreaking: removedSubpaths.length > 0 || removedLines.some(isDeclarationLine),
  };
}

function loadPackageManifest() {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
}

function collectEntrypoints(packageManifest) {
  const files = collectPackageFiles(join(root, "dist"));
  const subpaths = [...new Set(assertPackageExports(packageManifest.exports, files))];
  return subpaths.map((subpath) => ({ subpath, alias: createAlias(subpath) }));
}

function renderManifest(entrypoints) {
  return `${JSON.stringify({ formatVersion: 1, entrypoints }, null, 2)}\n`;
}

function generateApiSnapshot(packageManifest, entrypoints) {
  const temporaryDirectory = mkdtempSync(join(root, ".metafac-api-compat-"));
  try {
    const entryPointPath = join(temporaryDirectory, "entrypoint.d.ts");
    const reportOutputDirectory = join(temporaryDirectory, "reports");
    mkdirSync(reportOutputDirectory);
    writeFileSync(entryPointPath, createApiEntryPoint(
      entrypoints.map(({ subpath }) => subpath),
      packageManifest.exports,
      entryPointPath,
    ));
    const config = ExtractorConfig.prepare({
      configObject: {
        $schema: "https://developer.microsoft.com/json-schemas/api-extractor/v7/api-extractor.schema.json",
        projectFolder: root,
        mainEntryPointFilePath: entryPointPath,
        compiler: { tsconfigFilePath: join(root, "tsconfig.build.json") },
        apiReport: {
          enabled: true,
          reportFolder: reportOutputDirectory,
          reportTempFolder: reportOutputDirectory,
          reportFileName: "public-api",
          includeForgottenExports: true,
        },
        docModel: { enabled: false },
        dtsRollup: { enabled: false },
        tsdocMetadata: { enabled: false },
        newlineKind: "lf",
      },
      configObjectFullPath: join(root, "api-extractor.json"),
      packageJsonFullPath: join(root, "package.json"),
    });
    const result = Extractor.invoke(config, { localBuild: true });
    if (!result.succeeded) throw new Error(`API Extractor failed (${result.errorCount} errors, ${result.warningCount} warnings)`);
    return {
      entrypoints,
      manifest: renderManifest(entrypoints),
      report: readFileSync(join(reportOutputDirectory, "public-api.api.md"), "utf8").replace(/\r\n/gu, "\n"),
    };
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function readPreviousSnapshot() {
  if (!existsSync(reportPath) || !existsSync(manifestPath)) return undefined;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.formatVersion, 1, "Unsupported public API manifest format");
  assert.ok(Array.isArray(manifest.entrypoints), "Invalid public API manifest entrypoints");
  return {
    entrypoints: manifest.entrypoints,
    report: readFileSync(reportPath, "utf8").replace(/\r\n/gu, "\n"),
  };
}

function writeSnapshot(snapshot) {
  mkdirSync(reportDirectory, { recursive: true });
  writeFileSync(reportPath, snapshot.report);
  writeFileSync(manifestPath, snapshot.manifest);
}

function checkSnapshot(previous, current) {
  if (!previous) {
    console.error("Public API baseline is missing. Run 'pnpm api:report' and review the generated report.");
    process.exitCode = 1;
    return;
  }
  const comparison = compareApiSnapshots(previous, current);
  if (!comparison.changed) {
    console.log(`Public API report matches all ${current.entrypoints.length} exported subpaths.`);
    return;
  }
  console.error("Public API baseline is stale; review api-reports/public-api.api.md and run 'pnpm api:report' to update it.");
  if (comparison.removedSubpaths.length) console.error(`Removed subpaths: ${comparison.removedSubpaths.join(", ")}`);
  if (comparison.addedSubpaths.length) console.error(`Added subpaths: ${comparison.addedSubpaths.join(", ")}`);
  if (comparison.potentiallyBreaking) {
    const removedDeclarations = comparison.removedLines.filter(isDeclarationLine).length;
    console.error(`Potentially breaking API change: removed ${removedDeclarations} declaration line(s).`);
  } else {
    console.error("No removed API declarations detected; differences appear additive or metadata-only.");
  }
  process.exitCode = 1;
}

async function main() {
  const action = process.argv[2];
  if (action !== "--check" && action !== "--update") throw new Error("Expected --check or --update");
  const packageManifest = loadPackageManifest();
  const entrypoints = collectEntrypoints(packageManifest);
  const current = generateApiSnapshot(packageManifest, entrypoints);
  if (action === "--update") {
    writeSnapshot(current);
    console.log(`Updated API report for ${entrypoints.length} exported subpaths: api-reports/public-api.api.md`);
    return;
  }
  checkSnapshot(readPreviousSnapshot(), current);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
