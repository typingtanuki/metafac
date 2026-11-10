import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { installPlugin, listPlugins, removePlugin, updatePlugins } from "../src/plugins/manager.js";
import { addTrustGrants, commitManagedPluginState, readTrustGrants } from "../src/plugins/state.js";
import type { PluginTrustGrant } from "../src/plugins/state.js";
import { parseCanonicalPluginSpec } from "../src/plugins/spec.js";

const tempRoot = await mkdtemp(join(tmpdir(), "metafac-plugin-manager-"));
after(() => rm(tempRoot, { recursive: true, force: true }));
const packageName = "@acme/metafac-plugin-test";
const integrityV1 = integrity(1);
const integrityV2 = integrity(2);

function integrity(seed: number): string {
  return `sha512-${Buffer.alloc(64, seed).toString("base64")}`;
}

function summary(version: string, packageIntegrity: string, name = packageName): Record<string, unknown> {
  return {
    name,
    version,
    dist: { integrity: packageIntegrity },
    metafac: {
      apiVersion: 2,
      entrypoint: "./index.js",
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
    },
    author: { name: "Example Maintainer" },
    maintainers: [{ name: "Example Maintainer" }],
  };
}

async function createManagedState(
  projectDirectory: string,
  trustFilePath: string,
  version: string,
  packageIntegrity: string,
  apiVersion = 2,
  stateDirectory = join(projectDirectory, ".metafac", "plugins"),
): Promise<void> {
  const packageDirectory = join(stateDirectory, "node_modules", ...packageName.split("/"));
  await mkdir(packageDirectory, { recursive: true });
  await writeFile(join(stateDirectory, "package.json"), JSON.stringify({
    name: "metafac-plugin-set",
    version: "1.0.0",
    private: true,
    dependencies: { [packageName]: version },
  }));
  await writeFile(join(stateDirectory, "package-lock.json"), JSON.stringify({
    lockfileVersion: 3,
    packages: { "": { name: "metafac-plugin-set", version: "1.0.0" }, [`node_modules/${packageName}`]: { version, integrity: packageIntegrity } },
  }));
  await writeFile(join(packageDirectory, "package.json"), JSON.stringify({
    name: packageName,
    version,
    metafac: { apiVersion, entrypoint: "./index.js", effects: ["read-only"], credentials: [], requiredTools: [] },
  }));
  await writeFile(join(packageDirectory, "index.js"), "export default {};\n");
  await addTrustGrants(trustFilePath, [{ packageName, version, integrity: packageIntegrity }]);
}

function testOptions(projectDirectory: string, trustFilePath: string) {
  return { projectDirectory, trustFilePath, print: () => undefined };
}

test("legacy plugin state moves under .metafac/plugins without overwriting project configuration", async () => {
  const projectDirectory = join(tempRoot, "legacy-state");
  const trustFilePath = join(tempRoot, "legacy-state-trust.json");
  const legacyDirectory = join(projectDirectory, ".metafac");
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1, 2, legacyDirectory);
  await writeFile(join(legacyDirectory, "pipeline.ts"), "caller-owned workflow\n");

  const plugins = await listPlugins(testOptions(projectDirectory, trustFilePath));

  assert.equal(plugins.length, 1);
  assert.equal(plugins[0]?.packageDirectory, join(projectDirectory, ".metafac", "plugins", "node_modules", ...packageName.split("/")));
  assert.equal(await readFile(join(projectDirectory, ".metafac", "pipeline.ts"), "utf8"), "caller-owned workflow\n");
  await assert.rejects(readFile(join(legacyDirectory, "package.json")), { code: "ENOENT" });
  assert.equal(JSON.parse(await readFile(join(projectDirectory, ".metafac", "plugins", "package.json"), "utf8")).name, "metafac-plugin-set");
});

test("CLI commands launched from .metafac resolve plugin state in the project directory", async () => {
  const projectDirectory = join(tempRoot, "local-cli");
  const trustFilePath = join(tempRoot, "local-cli-trust.json");
  const metafacDirectory = join(projectDirectory, ".metafac");
  await mkdir(metafacDirectory, { recursive: true });
  await writeFile(join(metafacDirectory, "package.json"), JSON.stringify({
    name: "metafac-agent-project",
    private: true,
  }));
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1);

  const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const loaderPath = fileURLToPath(import.meta.resolve("tsx"));
  const output = execFileSync(process.execPath, ["--import", loaderPath, cliPath, "list"], {
    cwd: metafacDirectory,
    encoding: "utf8",
  });

  assert.match(output, new RegExp(packageName.replace("/", "\\/")));
});

test("plugin specs accept only canonical names and exact stable versions", () => {
  assert.deepEqual(parseCanonicalPluginSpec(`${packageName}@1.2.3`), { name: packageName, version: "1.2.3" });
  assert.deepEqual(parseCanonicalPluginSpec(packageName), { name: packageName });
  for (const invalid of [`alias@npm:${packageName}`, `${packageName}@latest`, `${packageName}@^1.0.0`, "./local-plugin", `${packageName}@1.0.0-beta.1`]) {
    assert.throws(() => parseCanonicalPluginSpec(invalid));
  }
});

test("declining installation consent leaves project plugin state and trust unchanged", async () => {
  const projectDirectory = join(tempRoot, "declined-install");
  const trustFilePath = join(tempRoot, "declined-install-trust.json");
  await mkdir(projectDirectory);
  let installCalls = 0;
  const runNpm = async (args: string[]) => {
    if (args[0] === "install") installCalls++;
    return { stdout: JSON.stringify(summary("1.0.0", integrityV1)) };
  };

  await assert.rejects(installPlugin(packageName, {
    ...testOptions(projectDirectory, trustFilePath),
    runNpm,
    confirmTrust: async () => false,
  }), /Trust declined/);
  assert.equal(installCalls, 0);
  await assert.rejects(readFile(join(projectDirectory, ".metafac", "plugins", "package.json")), { code: "ENOENT" });
  assert.deepEqual(await readTrustGrants(trustFilePath), []);
});

test("installation rejects unsupported plugin APIs before prompting or writing state", async () => {
  const projectDirectory = join(tempRoot, "incompatible-install");
  const trustFilePath = join(tempRoot, "incompatible-install-trust.json");
  await mkdir(projectDirectory);
  const registryMetadata = summary("1.0.0", integrityV1);
  const packageMetadata = registryMetadata.metafac as Record<string, unknown>;
  packageMetadata.apiVersion = 3;
  let installCalls = 0;
  let trustPrompts = 0;
  const runNpm = async (args: string[]) => {
    if (args[0] === "install") installCalls++;
    return { stdout: JSON.stringify(registryMetadata) };
  };

  await assert.rejects(installPlugin(packageName, {
    ...testOptions(projectDirectory, trustFilePath),
    runNpm,
    confirmTrust: async () => {
      trustPrompts++;
      return true;
    },
  }), /unsupported Metafac API version '3'; this host supports 2/);
  assert.equal(installCalls, 0);
  assert.equal(trustPrompts, 0);
  await assert.rejects(readFile(join(projectDirectory, ".metafac", "plugins", "package.json")), { code: "ENOENT" });
  assert.deepEqual(await readTrustGrants(trustFilePath), []);
});

test("failed npm installation leaves existing project package state untouched", async () => {
  const projectDirectory = join(tempRoot, "failed-install");
  const trustFilePath = join(tempRoot, "failed-install-trust.json");
  await mkdir(projectDirectory);
  const unrelatedPath = join(projectDirectory, "README.md");
  await writeFile(unrelatedPath, "preserve this project file\n");
  const runNpm = async (args: string[]) => {
    if (args[0] === "install") throw new Error("simulated install failure");
    return { stdout: JSON.stringify(summary("1.0.0", integrityV1)) };
  };

  await assert.rejects(installPlugin(packageName, {
    ...testOptions(projectDirectory, trustFilePath),
    runNpm,
    confirmTrust: async () => true,
  }), /simulated install failure/);
  await assert.rejects(readFile(join(projectDirectory, ".metafac", "plugins", "package.json")), { code: "ENOENT" });
  assert.equal(await readFile(unrelatedPath, "utf8"), "preserve this project file\n");
  assert.deepEqual(await readTrustGrants(trustFilePath), [{ packageName, version: "1.0.0", integrity: integrityV1 }]);
});

test("a partial state replacement rolls back all managed files", async () => {
  const projectDirectory = join(tempRoot, "rollback-state");
  const trustFilePath = join(tempRoot, "rollback-state-trust.json");
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1);
  const stateDirectory = join(projectDirectory, ".metafac", "plugins");
  await writeFile(join(stateDirectory, "user-notes.txt"), "preserve this state file\n");
  const previousManifest = await readFile(join(stateDirectory, "package.json"), "utf8");
  const previousLock = await readFile(join(stateDirectory, "package-lock.json"), "utf8");
  const previousPlugin = await readFile(join(stateDirectory, "node_modules", ...packageName.split("/"), "package.json"), "utf8");
  const stageDirectory = join(stateDirectory, "incomplete-stage");
  await mkdir(stageDirectory);
  await writeFile(join(stageDirectory, "package.json"), JSON.stringify({ name: "incomplete" }));

  await assert.rejects(commitManagedPluginState(stateDirectory, stageDirectory), /previous managed state was restored/);
  assert.equal(await readFile(join(stateDirectory, "package.json"), "utf8"), previousManifest);
  assert.equal(await readFile(join(stateDirectory, "package-lock.json"), "utf8"), previousLock);
  assert.equal(await readFile(join(stateDirectory, "node_modules", ...packageName.split("/"), "package.json"), "utf8"), previousPlugin);
  assert.equal(await readFile(join(stateDirectory, "user-notes.txt"), "utf8"), "preserve this state file\n");
});
test("declining a changed update preserves the installed lock and old trust grant", async () => {
  const projectDirectory = join(tempRoot, "declined-update");
  const trustFilePath = join(tempRoot, "declined-update-trust.json");
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1);
  const lockPath = join(projectDirectory, ".metafac", "plugins", "package-lock.json");
  const previousLock = await readFile(lockPath, "utf8");
  const previousGrants = await readTrustGrants(trustFilePath);
  let installCalls = 0;
  const runNpm = async (args: string[]) => {
    if (args[0] === "install") installCalls++;
    return { stdout: JSON.stringify(summary("2.0.0", integrityV2)) };
  };

  await assert.rejects(updatePlugins({
    ...testOptions(projectDirectory, trustFilePath),
    runNpm,
    confirmTrust: async () => false,
  }), /Trust declined/);
  assert.equal(installCalls, 0);
  assert.equal(await readFile(lockPath, "utf8"), previousLock);
  assert.deepEqual(await readTrustGrants(trustFilePath), previousGrants);
});

test("all changed packages need consent before any update or trust write", async () => {
  const projectDirectory = join(tempRoot, "multi-update");
  const trustFilePath = join(tempRoot, "multi-update-trust.json");
  const secondPackageName = "@acme/metafac-plugin-test-two";
  const secondIntegrityV1 = integrity(3);
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1);
  const stateDirectory = join(projectDirectory, ".metafac", "plugins");
  const manifestPath = join(stateDirectory, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { dependencies: Record<string, string> };
  manifest.dependencies[secondPackageName] = "1.0.0";
  await writeFile(manifestPath, JSON.stringify(manifest));
  const lockPath = join(stateDirectory, "package-lock.json");
  const lockfile = JSON.parse(await readFile(lockPath, "utf8")) as { packages: Record<string, unknown> };
  lockfile.packages[`node_modules/${secondPackageName}`] = { version: "1.0.0", integrity: secondIntegrityV1 };
  await writeFile(lockPath, JSON.stringify(lockfile));
  const secondPackageDirectory = join(stateDirectory, "node_modules", ...secondPackageName.split("/"));
  await mkdir(secondPackageDirectory, { recursive: true });
  await writeFile(join(secondPackageDirectory, "package.json"), JSON.stringify({
    name: secondPackageName,
    version: "1.0.0",
    metafac: { apiVersion: 2, entrypoint: "./index.js", effects: ["read-only"], credentials: [], requiredTools: [] },
  }));
  await addTrustGrants(trustFilePath, [{ packageName: secondPackageName, version: "1.0.0", integrity: secondIntegrityV1 }]);
  const previousManifest = await readFile(manifestPath, "utf8");
  const previousLock = await readFile(lockPath, "utf8");
  const previousGrants = await readTrustGrants(trustFilePath);
  let installCalls = 0;
  let confirmationRequests = 0;
  const runNpm = async (args: string[]) => {
    if (args[0] === "install") installCalls++;
    const name = args[1];
    return { stdout: JSON.stringify(summary("2.0.0", integrity(name === secondPackageName ? 4 : 5), name)) };
  };

  await assert.rejects(updatePlugins({
    ...testOptions(projectDirectory, trustFilePath),
    runNpm,
    confirmTrust: async () => ++confirmationRequests === 1,
  }), /Trust declined/);
  assert.equal(confirmationRequests, 2);
  assert.equal(installCalls, 0);
  assert.equal(await readFile(manifestPath, "utf8"), previousManifest);
  assert.equal(await readFile(lockPath, "utf8"), previousLock);
  assert.deepEqual(await readTrustGrants(trustFilePath), previousGrants);
});

test("list reports compatibility and exact-integrity trust status", async () => {
  const projectDirectory = join(tempRoot, "list-status");
  const trustFilePath = join(tempRoot, "list-status-trust.json");
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1, 1);

  const [plugin] = await listPlugins(testOptions(projectDirectory, trustFilePath));
  assert.equal(plugin.packageName, packageName);
  assert.equal(plugin.compatible, false);
  assert.equal(plugin.trusted, true);
});

test("removing the last plugin preserves unrelated project data and user trust", async () => {
  const projectDirectory = join(tempRoot, "remove-last");
  const trustFilePath = join(tempRoot, "remove-last-trust.json");
  await mkdir(projectDirectory);
  await createManagedState(projectDirectory, trustFilePath, "1.0.0", integrityV1);
  const stateDirectory = join(projectDirectory, ".metafac", "plugins");
  await writeFile(join(stateDirectory, "user-notes.txt"), "keep this file\n");
  await writeFile(join(projectDirectory, "README.md"), "unrelated project file\n");

  await removePlugin(packageName, testOptions(projectDirectory, trustFilePath));
  await assert.rejects(readFile(join(stateDirectory, "package.json")), { code: "ENOENT" });
  assert.equal(await readFile(join(stateDirectory, "user-notes.txt"), "utf8"), "keep this file\n");
  assert.equal(await readFile(join(projectDirectory, "README.md"), "utf8"), "unrelated project file\n");
  assert.deepEqual(await readTrustGrants(trustFilePath), [{ packageName, version: "1.0.0", integrity: integrityV1 } satisfies PluginTrustGrant]);
});
