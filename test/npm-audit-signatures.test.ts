import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { runNpmAuditSignatures } from "../src/integrations/npm-audit-signatures.js";
import { createNpmAuditSignaturesStep } from "../src/workflow/steps/code/npm-audit-signatures.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const commandOutput = (exitCode: number) => ({ exitCode, outputFile: "/tmp/npm-signatures.log", lineCount: 4, tail: ["verified"] });

test("npm audit signatures selects the native verification command and reports verification status separately", async () => {
  const calls: { file: string; args: readonly string[]; cwd: string; timeoutMs?: number; tailLines?: number }[] = [];
  const result = await runNpmAuditSignatures({ projectPath: "/repo" }, {
    run: async (options) => { calls.push(options); return commandOutput(0); },
  });
  assert.deepEqual(calls, [{
    file: process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "npm",
    args: process.platform === "win32" ? ["/d", "/s", "/c", '"npm.cmd audit signatures"'] : ["audit", "signatures"],
    cwd: "/repo",
    timeoutMs: 300_000,
    tailLines: 30,
  }]);
  assert.deepEqual(result, {
    check: "registry-signatures-and-provenance",
    passed: true,
    exitCode: 0,
    outputFile: "/tmp/npm-signatures.log",
    lineCount: 4,
    timedOut: false,
  });
});

test("npm signature command failure and invalid limits fail closed", async () => {
  const result = await runNpmAuditSignatures({ projectPath: "/repo" }, { run: async () => commandOutput(1) });
  assert.equal(result.passed, false);
  await assert.rejects(runNpmAuditSignatures({ projectPath: " " }), /project path/u);
  await assert.rejects(runNpmAuditSignatures({ projectPath: "/repo", timeoutMs: 301_000 }), /timeout/u);
});

test("npm audit signatures workflow step rejects command failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-npm-signatures-"));
  try {
    await writeFile(join(root, "package.json"), "{}\n");
    await git("git", ["init", "-q"], { cwd: root });
    await git("git", ["add", "."], { cwd: root });
    await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
    const workflowContext: WorkflowContext = { id: "npm-signatures", workflowName: "npm signatures", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
    const step = createNpmAuditSignaturesStep({ run: async () => commandOutput(9) });
    const action = step.action;
    assert.ok(action);
    assert.equal(action.id, "run-npm-audit-signatures");
    await assert.rejects(Promise.resolve(invokeAction(action, { projectPath: root }, workflowContext)), /npm audit signatures failed \(exit code 9\).*npm-signatures\.log/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
