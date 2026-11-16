import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listRustPackageFiles, verifyRustPackages } from "../src/integrations/rust-packages.js";

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "metafac-rust-packages-"));
  const aManifest = join(root, "crates", "alpha", "Cargo.toml");
  const bManifest = join(root, "crates", "beta", "Cargo.toml");
  await mkdir(join(root, "crates", "alpha", "src"), { recursive: true });
  await mkdir(join(root, "crates", "beta", "src"), { recursive: true });
  await writeFile(join(root, "Cargo.toml"), "[workspace]\nmembers = [\"crates/alpha\", \"crates/beta\"]\nresolver = \"2\"\n");
  await writeFile(aManifest, "[package]\nname = \"alpha\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
  await writeFile(bManifest, "[package]\nname = \"beta\"\nversion = \"0.2.0\"\nedition = \"2021\"\n");
  await writeFile(join(root, "crates", "alpha", "src", "lib.rs"), "pub fn value() -> u32 { 1 }\n");
  await writeFile(join(root, "crates", "beta", "src", "lib.rs"), "pub fn value() -> u32 { 2 }\n");
  return { root, aManifest, bManifest };
}

function metadata(root: string) {
  const packages = [
    { id: "alpha-id", name: "alpha", version: "0.1.0", manifest_path: join(root, "crates", "alpha", "Cargo.toml") },
    { id: "beta-id", name: "beta", version: "0.2.0", manifest_path: join(root, "crates", "beta", "Cargo.toml") },
    { id: "dep-id", name: "dependency", version: "1.0.0", manifest_path: "/external/dependency/Cargo.toml" },
  ];
  return JSON.stringify({ packages, workspace_members: ["alpha-id", "beta-id"] });
}

function sha256(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }

test("Cargo package listing returns only selected workspace crate files and manifest digests", async () => {
  const { root, aManifest, bManifest } = await workspace();
  try {
    const invocations: Array<{ args: string[]; cwd: string; timeout: number }> = [];
    const result = await listRustPackageFiles({ repositoryPath: root, packages: ["beta", "alpha"] }, { run: async (_file, args, cwd, timeout) => {
      invocations.push({ args, cwd, timeout });
      if (args[0] === "metadata") return { exitCode: 0, stdout: metadata(root) };
      return { exitCode: 0, stdout: args.includes("alpha") ? "Cargo.toml\nCargo.toml.orig\nsrc/lib.rs\n" : "Cargo.toml\nsrc/lib.rs\n" };
    } });
    assert.deepEqual(invocations.map((call) => call.args[0]), ["metadata", "package", "package"]);
    assert.ok(invocations.every((call) => call.args.includes("--locked")));
    assert.equal(invocations[1]!.args.includes("--list"), true);
    assert.equal(invocations[1]!.args[invocations[1]!.args.indexOf("--package") + 1], "beta");
    assert.equal(result.workspacePath, ".");
    assert.deepEqual(result.packages.map((pkg) => pkg.name), ["beta", "alpha"]);
    assert.deepEqual(result.packages[1]!.files, ["Cargo.toml", "Cargo.toml.orig", "src/lib.rs"]);
    assert.equal(result.packages[0]!.manifestPath, "crates/beta/Cargo.toml");
    assert.equal(result.packages[0]!.manifestSha256, sha256(await readFile(bManifest)));
    assert.equal(result.packages[1]!.manifestPath, "crates/alpha/Cargo.toml");
    assert.equal(result.packages[1]!.manifestSha256, sha256(await readFile(aManifest)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Cargo package builds and verifies selected archives and returns manifest and artifact digests", async () => {
  const { root, aManifest, bManifest } = await workspace();
  try {
    const archiveBytes = new Map<string, string>([["alpha", "alpha crate archive"], ["beta", "beta crate archive"]]);
    const commands: string[][] = [];
    const archivePaths: string[] = [];
    const result = await verifyRustPackages({ repositoryPath: root, packages: ["alpha", "beta"] }, { run: async (_file, args) => {
      commands.push(args);
      if (args[0] === "metadata") return { exitCode: 0, stdout: metadata(root) };
      const packageName = args[args.indexOf("--package") + 1]!;
      const targetDir = args[args.indexOf("--target-dir") + 1]!;
      const archiveDir = join(targetDir, "package");
      await mkdir(archiveDir, { recursive: true });
      const archivePath = join(archiveDir, `${packageName}-${packageName === "alpha" ? "0.1.0" : "0.2.0"}.crate`);
      archivePaths.push(archivePath);
      await writeFile(archivePath, archiveBytes.get(packageName)!);
      return { exitCode: 0, stdout: "Package verified" };
    } });
    assert.deepEqual(commands.map((args) => args[0]), ["metadata", "package", "package"]);
    assert.ok(commands.every((args) => args.includes("--locked")));
    assert.ok(commands.slice(1).every((args) => !args.includes("--no-verify")));
    assert.deepEqual(result.packages.map((pkg) => pkg.name), ["alpha", "beta"]);
    assert.equal(result.packages[0]!.manifestPath, "crates/alpha/Cargo.toml");
    assert.equal(result.packages[0]!.manifestSha256, sha256(await readFile(aManifest)));
    assert.equal(result.packages[1]!.manifestSha256, sha256(await readFile(bManifest)));
    assert.equal(result.packages[0]!.artifactName, "alpha-0.1.0.crate");
    assert.equal(result.packages[0]!.artifactSha256, sha256(archiveBytes.get("alpha")!));
    assert.equal(result.packages[1]!.artifactSha256, sha256(archiveBytes.get("beta")!));
    assert.equal(result.provenance, "not-assessed");
    assert.equal(result.passed, true);
    for (const archivePath of archivePaths) await assert.rejects(readFile(archivePath), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Cargo package operations reject unselected workspace crates, unsafe listings, and failed package builds", async () => {
  const { root } = await workspace();
  try {
    await assert.rejects(listRustPackageFiles({ repositoryPath: root, packages: ["dependency"] }, { run: async () => ({ exitCode: 0, stdout: metadata(root) }) }), /not a unique workspace member/);
    await assert.rejects(listRustPackageFiles({ repositoryPath: root, packages: ["alpha"] }, { run: async (_file, args) => args[0] === "metadata" ? { exitCode: 0, stdout: metadata(root) } : { exitCode: 0, stdout: "../outside.rs\n" } }), /invalid package file listing/);
    await assert.rejects(verifyRustPackages({ repositoryPath: root, packages: ["alpha"] }, { run: async (_file, args) => args[0] === "metadata" ? { exitCode: 0, stdout: metadata(root) } : { exitCode: 1, stderr: "private.example/path" } }), /raw output may contain private paths/);
    await assert.rejects(verifyRustPackages({ repositoryPath: root, packages: ["--workspace"] }), /invalid/);
    await assert.rejects(verifyRustPackages({ repositoryPath: root, packages: ["alpha"] }, { run: async (_file, args) => {
      if (args[0] === "metadata") return { exitCode: 0, stdout: metadata(root) };
      await writeFile(join(root, "crates", "alpha", "Cargo.toml"), "[package]\nname = \"alpha\"\nversion = \"9.9.9\"\n");
      return { exitCode: 0, stdout: "verified" };
    } }), /manifest changed during verification/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
