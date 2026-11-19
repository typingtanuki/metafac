import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertPackageExports } from "./package-exports.mjs";

const root = process.cwd();
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function run(file, args, cwd, label, env = process.env) {
  const result = spawnSync(file, args, {
    cwd,
    env,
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
function expectFailure(file, args, cwd, label) {
  const result = spawnSync(file, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(file),
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.notEqual(result.status, 0, `${label} unexpectedly succeeded`);
  return `${result.stdout}\n${result.stderr}`;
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
  run("git", ["init", "--quiet"], consumerDirectory, "initialize disposable Git consumer");
  const userGuidance = "# Consumer guidance\nKeep this file unchanged.\n";
  writeFileSync(join(consumerDirectory, "AGENTS.md"), userGuidance);
  const offlineEnvironment = { ...process.env, npm_config_offline: "true" };
  run(pnpmCommand, ["exec", "metafac", "init"], consumerDirectory, "initialize packed CLI consumer", offlineEnvironment);
  assert.equal(existsSync(join(consumerDirectory, "docs")), false, "packed init fixture must not provide consumer docs");
  assert.match(readFileSync(join(consumerDirectory, "AGENTS.md"), "utf8"), /^# Consumer guidance\nKeep this file unchanged\.\n/u);

  const check = (agent) => run(
    pnpmCommand,
    ["exec", "metafac", "init", "--agent", agent, "--check"],
    consumerDirectory,
    `${agent} initialized guidance check`,
  );
  check("codex");
  run(pnpmCommand, ["exec", "metafac", "init", "--agent", "claude"], consumerDirectory, "initialize Claude consumer guidance", offlineEnvironment);
  check("claude");
  run(pnpmCommand, ["exec", "metafac", "init", "--agent", "cursor"], consumerDirectory, "initialize Cursor consumer guidance", offlineEnvironment);
  check("cursor");

  for (const skillName of ["metafac", "metafac-workflow-author"]) {
    const skillDirectory = join(consumerDirectory, ".agents", "skills", skillName);
    const skill = readFileSync(join(skillDirectory, "SKILL.md"), "utf8");
    const documentationLinks = [...skill.matchAll(/\]\(([^)]+)\)/gu)]
      .map((match) => match[1])
      .filter((target) => target.startsWith("../../../.metafac/node_modules/metafac/docs/"));
    assert.ok(documentationLinks.length > 0, `${skillName} skill must link into the installed package docs`);
    for (const target of documentationLinks) {
      assert.equal(existsSync(resolve(skillDirectory, target)), true, `${skillName} link does not resolve: ${target}`);
    }
  }

  const skillPath = join(consumerDirectory, ".agents", "skills", "metafac", "SKILL.md");
  const installedSkill = readFileSync(skillPath, "utf8");
  writeFileSync(skillPath, `${installedSkill}\nLocal change.\n`);
  const drift = expectFailure(
    pnpmCommand,
    ["exec", "metafac", "init", "--agent", "codex", "--check"],
    consumerDirectory,
    "read-only skill drift check",
  );
  assert.match(drift, /Managed skill has local edits/u);
  assert.equal(readFileSync(join(consumerDirectory, "AGENTS.md"), "utf8").startsWith(userGuidance), true);
  assert.equal(readFileSync(skillPath, "utf8"), `${installedSkill}\nLocal change.\n`);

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
    "examples/workflows/node-package-manager-check.ts",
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
