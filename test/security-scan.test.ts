import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { runConfiguredSecurityScan, runSecurityScan } from "../src/integrations/security-scan.js";

const root = await mkdtemp(join(tmpdir(), "factory-security-scan-"));
after(() => rm(root, { recursive: true, force: true }));
const vulnerableOutput = JSON.stringify({ results: [{ packages: [
  { vulnerabilities: [{ id: "GHSA-first" }, { id: "CVE-first" }], groups: [{ ids: ["GHSA-first", "CVE-first"] }] },
  { vulnerabilities: [{ id: "GHSA-second" }], groups: [{ ids: ["GHSA-second"] }] },
] }] });
const cleanOutput = JSON.stringify({ results: [{ packages: [{ vulnerabilities: [], groups: [] }] }] });

test("security scanning is opt-in and blocking policy fails on findings", async () => {
  await rm(join(root, ".software-factory.json"), { force: true });
  let calls = 0;
  assert.equal(await runConfiguredSecurityScan(root, { run: async () => { calls++; return { exitCode: 0, stdout: cleanOutput }; } }), undefined);
  assert.equal(calls, 0);

  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ securityScan: { provider: "osv-scanner", policy: "blocking" } }));
  let invocation: { file: string; args: string[]; cwd: string; timeout: number } | undefined;
  const result = await runConfiguredSecurityScan(root, { run: async (file, args, cwd, timeout) => {
    invocation = { file, args, cwd, timeout };
    return { exitCode: 1, stdout: vulnerableOutput };
  } });
  assert.deepEqual(invocation, { file: "osv-scanner", args: ["scan", "source", "-r", ".", "--format=json"], cwd: root, timeout: 120_000 });
  assert.deepEqual(result, { tool: "osv-scanner", policy: "blocking", passed: false, vulnerabilityCount: 2, affectedPackageCount: 2, summary: "osv-scanner found 2 vulnerability group(s) affecting 2 package(s)" });
});

test("advisory policy reports vulnerabilities without failing validation", async () => {
  const result = await runSecurityScan({ repositoryPath: root, policy: "advisory" }, { run: async () => ({ exitCode: 1, stdout: vulnerableOutput }) });
  assert.equal(result.vulnerabilityCount, 2);
  assert.equal(result.passed, true);
  assert.equal(result.policy, "advisory");
});

test("clean scans pass and findings must agree with the scanner exit code", async () => {
  const clean = await runSecurityScan({ repositoryPath: root, policy: "blocking" }, { run: async () => ({ exitCode: 0, stdout: cleanOutput }) });
  assert.equal(clean.passed, true);
  assert.equal(clean.vulnerabilityCount, 0);
  await assert.rejects(runSecurityScan({ repositoryPath: root, policy: "blocking" }, { run: async () => ({ exitCode: 0, stdout: vulnerableOutput }) }), /exit status did not match/);
});

test("scanner configuration and output fail closed when invalid or unavailable", async () => {
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ securityScan: { provider: "unknown", policy: "blocking" } }));
  await assert.rejects(runConfiguredSecurityScan(root), /provider must be 'osv-scanner'/);
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ securityScan: { provider: "osv-scanner", policy: "blocking" } }));
  const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
  await assert.rejects(runConfiguredSecurityScan(root, { run: async () => { throw missing; } }), /osv-scanner is not installed/);
  await assert.rejects(runSecurityScan({ repositoryPath: root, policy: "blocking" }, { run: async () => ({ exitCode: 0, stdout: "not-json" }) }), /invalid JSON/);
  await assert.rejects(runSecurityScan({ repositoryPath: root, policy: "blocking" }, { run: async () => ({ exitCode: 128, stdout: "{}" }) }), /no supported dependency manifests/);
  await assert.rejects(runSecurityScan({ repositoryPath: root, policy: "blocking", timeoutMs: 301_000 }), /timeout must be between/);
});
