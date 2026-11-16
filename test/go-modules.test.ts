import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectGoModulePrivacy, runGoModuleIntegrityCheck } from "../src/integrations/go-modules.js";

async function moduleDirectory() {
  const root = await mkdtemp(join(tmpdir(), "metafac-go-modules-"));
  await mkdir(join(root, "module"));
  await writeFile(join(root, "module", "go.mod"), "module example.test/private\n\ngo 1.23\n");
  return { root, module: join(root, "module") };
}

test("Go module verification only reports cache-integrity success with recognized output", async () => {
  const { root, module } = await moduleDirectory();
  try {
    const calls: Array<{ args: string[]; cwd: string; timeout: number }> = [];
    const result = await runGoModuleIntegrityCheck({ repositoryPath: root, workspacePath: "module", timeoutMs: 1234 }, { run: async (args, cwd, timeout) => {
      calls.push({ args, cwd, timeout });
      return { exitCode: 0, stdout: "all modules verified\n" };
    } });
    assert.deepEqual(calls, [{ args: ["mod", "verify"], cwd: module, timeout: 1234 }]);
    assert.deepEqual(result, { passed: true, check: "module-cache-integrity", publisherVerification: "not-assessed", summary: "Go module cache contents verified" });
    const unknown = await runGoModuleIntegrityCheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: "" }) });
    assert.equal(unknown.passed, false);
    const failure = await runGoModuleIntegrityCheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 1, stdout: "private.example/secrets@v1: checksum mismatch" }) });
    assert.equal(failure.passed, false);
    assert.equal(JSON.stringify(failure).includes("private.example"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go module privacy inspection classifies private defaults and proxy fallbacks without disclosing values", async () => {
  const { root, module } = await moduleDirectory();
  try {
    const secretEndpoint = "https://alice:password@proxy.internal.example/mod";
    const result = await inspectGoModulePrivacy({ repositoryPath: root, workspacePath: "module" }, { run: async (args, cwd) => {
      assert.deepEqual(args, ["env", "-json", "GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOPROXY", "GOSUMDB"]);
      assert.equal(cwd, module);
      return { exitCode: 0, stdout: JSON.stringify({
        GOPRIVATE: "internal.example,*.team.example",
        GONOPROXY: "",
        GONOSUMDB: "internal.example/private",
        GOPROXY: `${secretEndpoint}|https://proxy.backup.example, direct, off`,
        GOSUMDB: "sum.golang.org",
      }) };
    } });
    assert.deepEqual(result.settings, {
      privatePatternsConfigured: true,
      privatePatternCount: 2,
      proxyBypass: "GOPRIVATE-default",
      checksumBypass: "GONOSUMDB",
      checksumDatabase: "default",
      proxies: [
        { kind: "proxy", fallback: "any-error" },
        { kind: "proxy", fallback: "404/410-only" },
        { kind: "direct", fallback: "404/410-only" },
        { kind: "off", fallback: "none" },
      ],
    });
    const serialized = JSON.stringify(result);
    for (const secret of [secretEndpoint, "alice", "password", "internal.example", "team.example"]) assert.equal(serialized.includes(secret), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go module privacy inspection distinguishes disabled checksum DB and malformed execution", async () => {
  const { root } = await moduleDirectory();
  try {
    const result = await inspectGoModulePrivacy({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: JSON.stringify({ GOPRIVATE: "", GONOPROXY: "", GONOSUMDB: "", GOPROXY: "off", GOSUMDB: "off" }) }) });
    assert.equal(result.settings.checksumDatabase, "disabled");
    assert.equal(result.settings.proxyBypass, "none");
    assert.deepEqual(result.settings.proxies, [{ kind: "off", fallback: "none" }]);
    await assert.rejects(inspectGoModulePrivacy({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: "not-json" }) }), /malformed/);
    await assert.rejects(inspectGoModulePrivacy({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 1, stderr: "internal secret host" }) }), /could not be inspected/);
    await assert.rejects(runGoModuleIntegrityCheck({ repositoryPath: root, workspacePath: "../outside" }), /stay inside the repository/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
