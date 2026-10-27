import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { test } from "node:test";
import { installPlugin, listPlugins, removePlugin, updatePlugins } from "../src/plugins/manager.js";
import { readTrustGrants } from "../src/plugins/state.js";
import { buildPrimeReport } from "../src/plugins/prime.js";

const execFileAsync = promisify(execFile);
const packageName = "@metafac/metafac-plugin-text-tools-example";

test("npm install, list, update, and remove use pinned project state without lifecycle scripts", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "metafac-plugin-install-"));
  const projectDirectory = join(tempRoot, "project");
  const packageDirectory = join(tempRoot, "package");
  const trustFilePath = join(tempRoot, "config", "trust.json");
  const markerPath = join(tempRoot, "unexpected-preinstall");
  const exampleDirectory = resolve("examples/plugins/text-tools");
  const originalRegistry = process.env.npm_config_registry;
  const originalCache = process.env.npm_config_cache;
  let server: ReturnType<typeof createServer> | undefined;

  try {
    await mkdir(projectDirectory);
    await mkdir(packageDirectory);
    const packageManifest = JSON.parse(await readFile(join(exampleDirectory, "package.json"), "utf8")) as Record<string, unknown>;
    packageManifest.scripts = { preinstall: `node -e "require('node:fs').writeFileSync('${markerPath}', 'ran')"` };
    const runtimeDependencyName = "metafac-plugin-runtime-helper";
    packageManifest.dependencies = { [runtimeDependencyName]: "1.0.0" };
    await writeFile(join(packageDirectory, "index.js"), `import "${runtimeDependencyName}";\n${await readFile(join(exampleDirectory, "index.js"), "utf8")}`);

    const runtimeDirectory = join(tempRoot, "runtime-dependency");
    await mkdir(runtimeDirectory);
    await writeFile(join(runtimeDirectory, "package.json"), JSON.stringify({ name: runtimeDependencyName, version: "1.0.0", type: "module", exports: "./index.js", files: ["index.js"] }));
    await writeFile(join(runtimeDirectory, "index.js"), "export const runtimeDependencyLoaded = true;\n");
    const runtimePackOutput = await execFileAsync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", tempRoot, runtimeDirectory], { cwd: process.cwd() });
    const [runtimePacked] = JSON.parse(runtimePackOutput.stdout) as Array<{ filename: string; integrity: string; shasum: string }>;
    const tarballs = new Map<string, Buffer>([[`/${runtimePacked.filename}`, await readFile(join(tempRoot, runtimePacked.filename))]]);
    const tarballPaths = new Map<string, string>([[runtimePacked.integrity, `/${runtimePacked.filename}`]]);
    const versionDocuments: Record<string, Record<string, unknown>> = {};
    for (const version of ["1.0.0", "1.1.0"]) {
      packageManifest.version = version;
      await writeFile(join(packageDirectory, "package.json"), JSON.stringify(packageManifest, null, 2));
      const packOutput = await execFileAsync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", tempRoot, packageDirectory], { cwd: process.cwd() });
      const [packed] = JSON.parse(packOutput.stdout) as Array<{ filename: string; integrity: string; shasum: string }>;
      const tarball = await readFile(join(tempRoot, packed.filename));
      assert.equal(packed.integrity, `sha512-${createHash("sha512").update(tarball).digest("base64")}`);
      tarballPaths.set(packed.integrity, `/${packed.filename}`);
      tarballs.set(`/${packed.filename}`, tarball);
      versionDocuments[version] = {
        name: packageName,
        version,
        description: "Example standalone steps and checks for Metafac plugin authors.",
        keywords: ["metafac-plugin"],
        dependencies: packageManifest.dependencies,
        metafac: packageManifest.metafac,
        dist: { integrity: packed.integrity, shasum: packed.shasum, tarball: "" },
      };
    }
    const runtimeVersionDocument: Record<string, unknown> = {
      name: runtimeDependencyName,
      version: "1.0.0",
      dist: { integrity: runtimePacked.integrity, shasum: runtimePacked.shasum, tarball: "" },
    };
    const registryDocuments = new Map([
      [packageName, { name: packageName, "dist-tags": { latest: "1.1.0" }, versions: versionDocuments }],
      [runtimeDependencyName, { name: runtimeDependencyName, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": runtimeVersionDocument } }],
    ]);
    const downloadPaths = new Set(tarballs.keys());
    server = createServer((request, response) => {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      const registryDocument = registryDocuments.get(path.slice(1));
      if (registryDocument) {
        response.writeHead(200, { "content-type": "application/vnd.npm.install-v1+json" });
        response.end(JSON.stringify(registryDocument));
      } else if (downloadPaths.has(path)) {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(tarballs.get(path));
      } else {
        response.writeHead(404);
        response.end("not found");
      }
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server!.once("error", rejectListen);
      server!.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const registry = `http://127.0.0.1:${address.port}/`;
    for (const registryDocument of registryDocuments.values()) {
      for (const document of Object.values(registryDocument.versions)) {
        const dist = document.dist as Record<string, unknown>;
        const tarballPath = tarballPaths.get(String(dist.integrity));
        assert.ok(tarballPath);
        dist.tarball = `${registry}${tarballPath.slice(1)}`;
      }
    }
    process.env.npm_config_registry = registry;
    process.env.npm_config_cache = join(tempRoot, "npm-cache");

    await installPlugin(`${packageName}@1.0.0`, {
      projectDirectory,
      trustFilePath,
      confirmTrust: async () => true,
      print: () => undefined,
    });
    const [plugin] = await listPlugins({ projectDirectory, trustFilePath });
    assert.equal(plugin.packageName, packageName);
    assert.equal(plugin.version, "1.0.0");
    assert.equal(plugin.trusted, true);
    assert.equal(plugin.compatible, true);
    await assert.rejects(readFile(markerPath), { code: "ENOENT" });
    const initialPrime = await buildPrimeReport({ projectDirectory, trustFilePath });
    assert.equal(initialPrime.plugins.length, 1, JSON.stringify(initialPrime));
    assert.deepEqual(initialPrime.plugins[0].entries.map((entry) => entry.id), [
      `${packageName}#contains-word`,
      `${packageName}#word-count`,
    ]);

    let updateConsentRequests = 0;
    await updatePlugins({
      projectDirectory,
      trustFilePath,
      confirmTrust: async () => {
        updateConsentRequests++;
        return true;
      },
      print: () => undefined,
    });
    const [updatedPlugin] = await listPlugins({ projectDirectory, trustFilePath });
    assert.equal(updatedPlugin.version, "1.1.0");
    assert.equal(updatedPlugin.trusted, true);
    assert.equal(updateConsentRequests, 1);
    assert.equal((await readTrustGrants(trustFilePath)).length, 2);
    await assert.rejects(readFile(markerPath), { code: "ENOENT" });
    const updatedPrime = await buildPrimeReport({ projectDirectory, trustFilePath });
    assert.equal(updatedPrime.plugins[0].version, "1.1.0");

    await removePlugin(packageName, { projectDirectory, trustFilePath, print: () => undefined });
    assert.deepEqual(await listPlugins({ projectDirectory, trustFilePath }), []);
    const removedPrime = await buildPrimeReport({ projectDirectory, trustFilePath });
    assert.deepEqual(removedPrime.plugins, []);
  } finally {
    if (server?.listening) await new Promise<void>((resolveClose, rejectClose) => server!.close((error) => error ? rejectClose(error) : resolveClose()));
    if (originalRegistry === undefined) delete process.env.npm_config_registry;
    else process.env.npm_config_registry = originalRegistry;
    if (originalCache === undefined) delete process.env.npm_config_cache;
    else process.env.npm_config_cache = originalCache;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
