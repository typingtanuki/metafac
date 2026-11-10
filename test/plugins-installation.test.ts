import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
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
    const metafacDirectory = join(projectDirectory, ".metafac");
    await mkdir(metafacDirectory);
    const toolingManifest = `${JSON.stringify({ name: "metafac-agent-project", private: true, devDependencies: { metafac: "link:../.." } })}\n`;
    const toolingLockfile = "pnpm tooling state sentinel\n";
    await writeFile(join(metafacDirectory, "package.json"), toolingManifest);
    await writeFile(join(metafacDirectory, "pnpm-lock.yaml"), toolingLockfile);
    await mkdir(packageDirectory);
    const packageManifest = JSON.parse(await readFile(join(exampleDirectory, "package.json"), "utf8")) as Record<string, unknown>;
    packageManifest.scripts = { preinstall: `node -e "require('node:fs').writeFileSync('${markerPath}', 'ran')"` };
    await writeFile(join(packageDirectory, "index.js"), await readFile(join(exampleDirectory, "index.js")));

    const zodDirectory = await realpath(resolve("node_modules/zod"));
    const zodManifest = JSON.parse(await readFile(join(zodDirectory, "package.json"), "utf8")) as { name: string; version: string; dependencies?: Record<string, string> };
    await execFileAsync("pnpm", ["pack", "--pack-destination", tempRoot], { cwd: zodDirectory });
    const zodFilename = `${zodManifest.name}-${zodManifest.version}.tgz`;
    const zodTarball = await readFile(join(tempRoot, zodFilename));
    const zodIntegrity = `sha512-${createHash("sha512").update(zodTarball).digest("base64")}`;
    const zodShasum = createHash("sha1").update(zodTarball).digest("hex");
    const tarballs = new Map<string, Buffer>([[`/${zodFilename}`, zodTarball]]);
    const tarballPaths = new Map<string, string>([[zodIntegrity, `/${zodFilename}`]]);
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
    const zodVersionDocument: Record<string, unknown> = {
      name: zodManifest.name,
      version: zodManifest.version,
      dependencies: zodManifest.dependencies,
      dist: { integrity: zodIntegrity, shasum: zodShasum, tarball: "" },
    };
    const registryDocuments = new Map([
      [packageName, { name: packageName, "dist-tags": { latest: "1.1.0" }, versions: versionDocuments }],
      [zodManifest.name, { name: zodManifest.name, "dist-tags": { latest: zodManifest.version }, versions: { [zodManifest.version]: zodVersionDocument } }],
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
    assert.equal(await readFile(join(metafacDirectory, "package.json"), "utf8"), toolingManifest);
    assert.equal(await readFile(join(metafacDirectory, "pnpm-lock.yaml"), "utf8"), toolingLockfile);
  } finally {
    if (server?.listening) await new Promise<void>((resolveClose, rejectClose) => server!.close((error) => error ? rejectClose(error) : resolveClose()));
    if (originalRegistry === undefined) delete process.env.npm_config_registry;
    else process.env.npm_config_registry = originalRegistry;
    if (originalCache === undefined) delete process.env.npm_config_cache;
    else process.env.npm_config_cache = originalCache;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
