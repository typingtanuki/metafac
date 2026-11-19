import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { test } from "node:test";

const execFileAsync = promisify(execFile);
const cli = resolve("src/cli.ts");

async function runCli(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 10_000,
  });
  return stdout;
}

test("CLI exposes executable identity and routes plugin discovery to built-in contracts", async () => {
  const [version, help, prime] = await Promise.all([
    runCli("--version"),
    runCli("--help"),
    runCli("prime", "--json"),
  ]);

  assert.match(version, /^metafac \d+\.\d+\.\d+ \(entrypoint sha256:[a-f0-9]{64}\)\r?\n?$/u);
  assert.match(help, /discover <canonical-package-name/u);
  assert.match(help, /init \[--agent codex\|claude\|cursor\] \[--check\]/u);
  const report = JSON.parse(prime) as { plugins: unknown[]; toolGuidance: string };
  assert.deepEqual(report.plugins, []);
  assert.match(report.toolGuidance, /docs\/reference\/capabilities\.md/u);
  assert.match(report.toolGuidance, /does not wire tools or grant authorization/u);
});
