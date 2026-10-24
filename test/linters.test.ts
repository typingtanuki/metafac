import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectLinter, runLinter } from "../src/integrations/linters.js";
import { processDiagnostics } from "../src/integrations/process-diagnostics.js";

async function project() { return mkdtemp(join(tmpdir(), "factory-linter-")); }

test("linter autodetection uses project configuration and refuses ambiguous tools", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "eslint.config.js"), "export default [];\n");
    assert.equal(await detectLinter(root), "eslint");
    await writeFile(join(root, "biome.json"), "{}\n");
    await assert.rejects(detectLinter(root), /Multiple linters detected/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("lint step invokes selected tool without a shell and normalizes exit status", async () => {
  const root = await project();
  try {
    const result = await runLinter({ projectPath: root, tool: "prettier" }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "npm"); assert.deepEqual(args, ["exec", "--offline", "--", "prettier", "--check", "."]);
      assert.equal(cwd, root); assert.equal(timeout, 30_000);
      return { exitCode: 1, stdout: "", stderr: "format issue\nAPI_TOKEN=secret" };
    } });
    assert.deepEqual(result, { tool: "prettier", passed: false, exitCode: 1, summary: "prettier reported issues (exit 1)\nCheck output (untrusted; truncated):\nformat issue\nAPI_TOKEN=[REDACTED]" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("process diagnostics redact common credentials and retain only a bounded tail", () => {
  const output = processDiagnostics({ stdout: `${"x".repeat(2500)}\nBearer secret-token` });
  assert.ok(output.length < 2100);
  assert.ok(output.endsWith("Bearer [REDACTED]"));
});

test("linter rejects invalid timeouts and reports missing tools", async () => {
  await assert.rejects(runLinter({ projectPath: "/tmp", tool: "eslint", timeoutMs: 1 }), /timeout/);
  await assert.rejects(runLinter({ projectPath: "/tmp", tool: "ktlint" }, { run: async () => { throw new Error("ktlint is not installed"); } }), /not installed/);
});
