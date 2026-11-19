import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertPackageExports } from "./package-exports.mjs";

const root = process.cwd();
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(file, args, cwd, label) {
  const result = spawnSync(file, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(file),
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status}):\n${result.stdout.trim()}\n${result.stderr.trim()}`);
  }
  return result;
}

function pack(path, destination) {
  const args = destination
    ? ["pack", "--json", "--pack-destination", destination, ...(path ? [path] : [])]
    : ["pack", "--dry-run", "--ignore-scripts", "--json", ...(path ? [path] : [])];
  const result = run(npmCommand, args, root, "npm pack");
  const [artifact] = JSON.parse(result.stdout);
  if (!artifact || !Array.isArray(artifact.files)) throw new Error("npm pack returned an invalid artifact manifest");
  return {
    files: new Map(artifact.files.map(({ path: filePath, mode }) => [filePath, mode])),
    ...(artifact.filename ? { filename: artifact.filename } : {}),
  };
}

function assertRequiredFiles(files, requiredFiles, artifactName) {
  for (const file of requiredFiles) {
    assert.equal(files.has(file), true, `${artifactName} is missing '${file}'`);
  }
}

function checkPackedTypes(tarballPath, entrypoints) {
  run(pnpmCommand, [
    "exec", "attw", tarballPath, "--profile", "esm-only", "--entrypoints", ...entrypoints,
  ], root, "Are the Types Wrong");
}

function checkInstalledConsumer(tarballName, tempDirectory, packageManifest) {
  const consumerDirectory = join(tempDirectory, "consumer");
  mkdirSync(consumerDirectory);
  const nodeTypes = packageManifest.devDependencies?.["@types/node"];
  if (typeof nodeTypes !== "string") throw new Error("The consumer typecheck requires the project's @types/node version");
  writeFileSync(join(consumerDirectory, "package.json"), JSON.stringify({
    private: true,
    type: "module",
    dependencies: { metafac: `file:../${tarballName}` },
    devDependencies: { "@types/node": nodeTypes },
  }, null, 2));
  run(pnpmCommand, ["install", "--offline", "--ignore-scripts", "--ignore-workspace", "--no-frozen-lockfile", "--reporter=append-only"], consumerDirectory, "offline consumer install");

  const cli = run(pnpmCommand, ["exec", "metafac", "--help"], consumerDirectory, "installed CLI smoke test");
  assert.match(cli.stdout, /Usage: metafac <command>/u);
  assert.match(cli.stdout, /discover <canonical-package-name/u);
  assert.match(cli.stdout, /init \[--agent codex\|claude\|cursor\] \[--check\]/u);
  const version = run(pnpmCommand, ["exec", "metafac", "--version"], consumerDirectory, "installed CLI version smoke test");
  assert.match(version.stdout, /^metafac \d+\.\d+\.\d+ \(entrypoint sha256:[a-f0-9]{64}\)\r?\n?$/u);
  const prime = run(pnpmCommand, ["exec", "metafac", "prime", "--json"], consumerDirectory, "installed CLI capability smoke test");
  const report = JSON.parse(prime.stdout);
  assert.match(report.toolGuidance, /docs\/reference\/capabilities\.md/u);
  assert.match(report.toolGuidance, /does not wire tools or grant authorization/u);
  const runtimeSmoke = [
    'import assert from "node:assert/strict";',
    'import { createNugetRestoreCommand, runNugetRestore } from "metafac/integrations/nuget-restore";',
    'import { runGoVulncheck } from "metafac/integrations/go-vulncheck";',
    'import { createNugetRestoreStep } from "metafac/workflow/steps/code/nuget-restore";',
    'assert.equal(createNugetRestoreCommand("/repo/App.csproj", "/repo/NuGet.Config").args.includes("--locked-mode"), true);',
    'assert.equal(typeof runNugetRestore, "function");',
    'assert.equal(typeof runGoVulncheck, "function");',
    'assert.equal(createNugetRestoreStep().action.id, "run-nuget-locked-restore");',
  ].join("\n");
  run(process.execPath, ["--input-type=module", "-e", runtimeSmoke], consumerDirectory, "installed ESM consumer smoke test");

  writeFileSync(join(consumerDirectory, "consumer.mts"), [
    'import { createNugetRestoreCommand, runNugetRestore, type NugetRestoreOptions, type NugetRestoreResult } from "metafac/integrations/nuget-restore";',
    'import { runGoVulncheck, type GoVulncheckResult } from "metafac/integrations/go-vulncheck";',
    'import { createNugetRestoreStep } from "metafac/workflow/steps/code/nuget-restore";',
    'const options: NugetRestoreOptions = { repositoryPath: ".", targetPath: "App.csproj", nugetConfigPath: "NuGet.Config" };',
    'const command: { file: "dotnet"; args: string[] } = createNugetRestoreCommand("/repo/App.csproj", "/repo/NuGet.Config");',
    'const result: Promise<NugetRestoreResult> = runNugetRestore(options);',
    'const goResult: Promise<GoVulncheckResult> = runGoVulncheck({ repositoryPath: "." });',
    'const step = createNugetRestoreStep();',
    'void [command, result, goResult, step];',
  ].join("\n"));
  writeFileSync(join(consumerDirectory, "tsconfig.json"), JSON.stringify({
    compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022", strict: true, noEmit: true },
    include: ["consumer.mts"],
  }, null, 2));
  run(pnpmCommand, ["--dir", root, "exec", "tsc", "--project", join(consumerDirectory, "tsconfig.json")], root, "installed declaration consumer typecheck");
}

const packageManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const tempDirectory = mkdtempSync(join(root, ".metafac-package-check-"));
try {
  const artifact = pack(".", tempDirectory);
  if (!artifact.filename) throw new Error("npm pack did not return a tarball filename");
  const tarballPath = join(tempDirectory, artifact.filename);
  const publicEntrypoints = assertPackageExports(packageManifest.exports, artifact.files);
  run(process.execPath, [join(root, "scripts/api-compatibility.mjs"), "--check"], root, "public API compatibility");
  for (const [name, target] of Object.entries(packageManifest.bin ?? {})) {
    const packagedPath = target.replace(/^\.\//u, "");
    assert.equal(artifact.files.has(packagedPath), true, `package bin '${name}' is missing from the npm artifact`);
    if (process.platform !== "win32") {
      assert.notEqual((artifact.files.get(packagedPath) ?? 0) & 0o111, 0, `package bin '${name}' is not executable in the npm artifact`);
    }
  }
  assertRequiredFiles(artifact.files, [
    "dist/plugins/index.js",
    "docs/reference/plugin-api.md",
    "docs/how-to-guides/migrate-to-plugins.md",
    "examples/plugins/text-tools/package.json",
    "agent/skills/metafac/SKILL.md",
  ], "npm artifact");

  const exampleManifest = JSON.parse(readFileSync(join(root, "examples/plugins/text-tools/package.json"), "utf8"));
  assert.equal(exampleManifest.metafac?.apiVersion, 2, "example plugin must declare a supported API version");
  const exampleFiles = pack("examples/plugins/text-tools").files;
  assertRequiredFiles(exampleFiles, ["package.json", "index.js", "README.md"], "example plugin artifact");

  checkPackedTypes(tarballPath, publicEntrypoints);
  checkInstalledConsumer(artifact.filename, tempDirectory, packageManifest);
} finally {
  rmSync(tempDirectory, { recursive: true, force: true });
}
