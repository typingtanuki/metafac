import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBugReproduction } from "../src/workflow/bug-reproduction.js";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
after(async () => { await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true }))); });
async function repository() {
  const path = await mkdtemp(join(tmpdir(), "metafac-repro-"));
  directories.push(path);
  await execFileAsync("git", ["init", "-q"], { cwd: path });
  await execFileAsync("git", ["config", "user.name", "Test"], { cwd: path });
  await execFileAsync("git", ["config", "user.email", "test@example.invalid"], { cwd: path });
  await writeFile(join(path, "probe.test.ts"), "assert.equal(1, 2);\n");
  await execFileAsync("git", ["add", "probe.test.ts"], { cwd: path });
  await execFileAsync("git", ["commit", "-qm", "probe"], { cwd: path });
  return path;
}

const result = (exitCode: number) => ({ exitCode, stdout: exitCode === 0 ? "passed" : "", stderr: exitCode === 0 ? "" : "AssertionError: expected value", tail: [], outputFile: "/tmp/repro.log", lineCount: 1 });

test("reproduction evidence binds probe bytes and source revision to failing or passing result", async () => {
  const root = await repository();
  const options = { repositoryPath: root, probePath: "probe.test.ts", executable: "node", args: ["--test", "probe.test.ts"], expectedFailure: "AssertionError" };
  const reproduced = await runBugReproduction(options, { run: async () => result(1) });
  assert.equal(reproduced.outcome, "reproduced");
  assert.equal(reproduced.sourceStable, true);
  assert.equal(reproduced.probeSha256.length, 64);
  const notReproduced = await runBugReproduction(options, { run: async () => result(0) });
  assert.equal(notReproduced.outcome, "not-reproduced");
  assert.equal(notReproduced.requiresReview, true);
  assert.equal((await readFile(join(root, "probe.test.ts"), "utf8")), "assert.equal(1, 2);\n");
});

test("reproduction rejects escaped probes and invalidates source changes during the command", async () => {
  const root = await repository();
  const options = { repositoryPath: root, probePath: "probe.test.ts", executable: "node", args: [], expectedFailure: "AssertionError" };
  await assert.rejects(() => runBugReproduction({ ...options, probePath: "../outside" }, { run: async () => result(1) }), /repository-relative/);
  const invalidated = await runBugReproduction(options, { run: async () => {
    await writeFile(join(root, "other.ts"), "changed\n");
    return result(1);
  } });
  assert.equal(invalidated.outcome, "invalidated");
  assert.equal(invalidated.requiresReview, true);
});

test("nonmatching failures and unavailable runtimes are never treated as reproductions", async () => {
  const root = await repository();
  const options = { repositoryPath: root, probePath: "probe.test.ts", executable: "node", args: [], expectedFailure: "AssertionError" };
  const mismatch = await runBugReproduction(options, { run: async () => ({ ...result(1), stderr: "different failure" }) });
  assert.equal(mismatch.outcome, "not-reproduced");
  const timedOut = await runBugReproduction(options, { run: async () => ({ ...result(1), timedOut: true }) });
  assert.equal(timedOut.outcome, "blocked");
});
