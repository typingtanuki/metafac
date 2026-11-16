import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runGoVulncheck } from "../src/integrations/go-vulncheck.js";

async function moduleDirectory() {
  const root = await mkdtemp(join(tmpdir(), "metafac-go-vulncheck-"));
  const module = join(root, "module");
  await mkdir(module);
  await writeFile(join(module, "go.mod"), "module example.test/private\n\ngo 1.23\n");
  return { root, module };
}

const stream = [
  { config: { protocol_version: "v1.0.0", db: "https://vuln.go.dev", db_last_modified: "2026-02-01T00:00:00Z", scan_level: "symbol" } },
  { osv: { id: "GO-2026-0001", summary: "Private advisory details" } },
  { finding: { osv: "GO-2026-0001", trace: [{ module: "private.example/module", version: "v1.0.0" }], fixed_version: "v1.2.0" } },
  { osv: { id: "GO-2026-0002", summary: "Reachable advisory details" } },
  { finding: { osv: "GO-2026-0002", trace: [{ function: "main.main" }, { function: "example/vulnerable.Call" }] } },
].map((message) => JSON.stringify(message)).join("\n");

test("govulncheck records selected scope, dependency presence, call paths, and database age", async () => {
  const { root, module } = await moduleDirectory();
  try {
    let invocation: { file: string; args: string[]; cwd: string; timeout: number } | undefined;
    const result = await runGoVulncheck({ repositoryPath: root, workspacePath: "module", packagePatterns: ["./pkg/..."], timeoutMs: 2345 }, {
      now: () => new Date("2026-03-03T00:00:00Z"),
      run: async (file, args, cwd, timeout) => {
        invocation = { file, args, cwd, timeout };
        return { exitCode: 0, stdout: stream };
      },
    });
    assert.deepEqual(invocation, { file: "govulncheck", args: ["-json", "./pkg/..."], cwd: module, timeout: 2345 });
    assert.equal(result.tool, "govulncheck");
    assert.equal(result.workspacePath, "module");
    assert.deepEqual(result.packagePatterns, ["./pkg/..."]);
    assert.equal(result.passed, false);
    assert.equal(result.vulnerabilityCount, 2);
    assert.equal(result.dependencyOnlyCount, 1);
    assert.equal(result.callPathCount, 1);
    assert.deepEqual(result.findings, [
      { advisoryId: "GO-2026-0001", reachability: "dependency-only", callPathCount: 0, fixedVersion: "v1.2.0" },
      { advisoryId: "GO-2026-0002", reachability: "call-path", callPathCount: 1 },
    ]);
    assert.equal(result.databaseLastModified, "2026-02-01T00:00:00.000Z");
    assert.equal(result.databaseAgeDays, 30);
    assert.equal(result.databaseFreshness, "stale");
    const serialized = JSON.stringify(result);
    for (const privateDetail of ["private.example", "example/vulnerable", "Private advisory details", "vuln.go.dev"]) assert.equal(serialized.includes(privateDetail), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("govulncheck reports recent or unknown advisory-data freshness", async () => {
  const { root } = await moduleDirectory();
  try {
    const current = JSON.stringify({ config: { protocol_version: "v1.0.0", db_last_modified: "2026-03-02T00:00:00Z" } });
    const fresh = await runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { now: () => new Date("2026-03-03T00:00:00Z"), run: async () => ({ exitCode: 0, stdout: current }) });
    assert.equal(fresh.passed, true);
    assert.equal(fresh.databaseAgeDays, 1);
    assert.equal(fresh.databaseFreshness, "recent");
    const unknown = await runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: JSON.stringify({ config: { protocol_version: "v1.0.0" } }) }) });
    assert.equal(unknown.databaseFreshness, "unknown");
    assert.equal(unknown.databaseAgeDays, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("govulncheck fails closed on invalid scope, timeout, unavailable tool, nonzero exit, and malformed JSON", async () => {
  const { root } = await moduleDirectory();
  try {
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module", packagePatterns: ["--help"] }), /packagePatterns/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "../outside" }), /stay inside the repository/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module", timeoutMs: 300_001 }), /timeoutMs/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: null, timedOut: true }) }), /timed out/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: null, launchErrorCode: "ENOENT" }) }), /not installed/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 1, stderr: "private.example/path" }) }), /raw output may contain private source paths/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: "not-json" }) }), /invalid or unsupported JSON/);
    await assert.rejects(runGoVulncheck({ repositoryPath: root, workspacePath: "module" }, { run: async () => ({ exitCode: 0, stdout: JSON.stringify({ config: { protocol_version: "v2.0.0" } }) }) }), /invalid or unsupported JSON/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
