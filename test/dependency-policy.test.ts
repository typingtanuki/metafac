import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeDependencyPolicyResult } from "../src/integrations/dependency-policy.js";

test("dependency policy results preserve ecosystem, source, scope, and partial-coverage limits", () => {
  const result = normalizeDependencyPolicyResult({
    ecosystem: "go",
    coverage: "partial",
    dataSource: "govulncheck database updated 2026-10-31",
    scanScope: ["./...", "./..."],
    limitations: ["Only known vulnerability call paths are reported."],
    passed: true,
    findings: [],
  });
  assert.equal(result.ecosystem, "go");
  assert.equal(result.dataSource, "govulncheck database updated 2026-10-31");
  assert.deepEqual(result.scanScope, ["./..."]);
  assert.equal(result.coverage, "partial");
});

test("unsupported coverage and findings cannot be reported as passing", () => {
  assert.throws(() => normalizeDependencyPolicyResult({
    ecosystem: "typescript",
    coverage: "unsupported",
    dataSource: "none",
    scanScope: ["package-lock.json"],
    limitations: ["No scanner configured."],
    passed: true,
    findings: [],
  }), /cannot pass/u);
  assert.throws(() => normalizeDependencyPolicyResult({
    ecosystem: "rust",
    coverage: "partial",
    dataSource: "cargo-deny",
    scanScope: ["workspace"],
    limitations: ["Advisory check only."],
    passed: true,
    findings: [{ id: "RUSTSEC-0000-0000", severity: "high", summary: "Known advisory" }],
  }), /with findings cannot pass/u);
  assert.throws(() => normalizeDependencyPolicyResult({
    ecosystem: "go",
    coverage: "partial",
    dataSource: "govulncheck",
    scanScope: [],
    limitations: ["No packages selected"],
    passed: false,
    findings: [],
  }), /Too small|at least 1/u);
});
