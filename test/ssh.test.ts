import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkSshReadiness, copyFileFromRemote, copyFileToRemote, executeRemoteCommand, sshReadinessCheck } from "../src/integrations/ssh.js";
import { sshWorkflow } from "../examples/ssh-workflow.js";

test("SSH uses strict host-key checking, existing credentials, and argument-safe commands and transfers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-ssh-"));
  const bin = join(directory, "bin");
  const log = join(directory, "calls.jsonl");
  await mkdir(bin);
  await writeFile(join(bin, "ssh"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.SSH_TEST_LOG, JSON.stringify({ binary: "ssh", args: process.argv.slice(2) }) + "\\n");
console.log("remote output");
`, { mode: 0o755 });
  await writeFile(join(bin, "scp"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.SSH_TEST_LOG, JSON.stringify({ binary: "scp", args: process.argv.slice(2) }) + "\\n");
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.SSH_TEST_LOG = log;
  try {
    const command = "printf 'literal; command'";
    const result = await executeRemoteCommand({ host: "host.invalid", username: "factory", port: 2222, timeoutMs: 5_000, command });
    assert.deepEqual(result, { stdout: "remote output\n", stderr: "" });
    await checkSshReadiness({ host: "host.invalid" });
    await copyFileToRemote({ host: "host.invalid", localPath: "./file $(not-a-shell).txt", remotePath: "/tmp/file.txt" });
    await copyFileFromRemote({ host: "host.invalid", localPath: "./downloaded file.txt", remotePath: "/tmp/file.txt" });

    const calls = (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { binary: string; args: string[] });
    const sshCall = calls[0]!;
    assert.equal(sshCall.binary, "ssh");
    assert.ok(sshCall.args.includes("StrictHostKeyChecking=yes"));
    assert.ok(sshCall.args.includes("BatchMode=yes"));
    assert.ok(sshCall.args.includes("ForwardAgent=no"));
    assert.ok(sshCall.args.includes("ConnectTimeout=5"));
    assert.ok(!sshCall.args.includes("-i"));
    assert.deepEqual(sshCall.args.slice(-2), ["factory@host.invalid", command]);
    assert.deepEqual(calls[1]!.args.slice(-2), ["host.invalid", "true"]);
    assert.deepEqual(calls[2]!.args.slice(-2), [resolve("./file $(not-a-shell).txt"), "host.invalid:/tmp/file.txt"]);
    assert.deepEqual(calls[3]!.args.slice(-2), ["host.invalid:/tmp/file.txt", resolve("./downloaded file.txt")]);
    assert.ok(calls[2]!.args.includes("StrictHostKeyChecking=yes"));
    assert.equal(sshWorkflow.steps.length, 4);
    assert.equal(await sshReadinessCheck.check({ context: { id: "test", workflowName: "test", startedAt: "", status: "running", steps: [], metadata: new Map() }, host: "host.invalid" }), true);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.SSH_TEST_LOG;
    await rm(directory, { recursive: true, force: true });
  }
});

test("SSH failures do not expose stderr and unsafe targets or paths are rejected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-ssh-failure-"));
  const bin = join(directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "ssh"), `#!/usr/bin/env node
process.stderr.write("private credential text");
process.exit(255);
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  try {
    await assert.rejects(checkSshReadiness({ host: "host.invalid" }), (error: Error) => {
      assert.match(error.message, /failed \(255\)/);
      assert.doesNotMatch(error.message, /private credential text/);
      return true;
    });
    assert.match(String(await sshReadinessCheck.check({ context: { id: "test", workflowName: "test", startedAt: "", status: "running", steps: [], metadata: new Map() }, host: "host.invalid" })), /failed \(255\)/);
    await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: "true", timeoutMs: 300_001 }), /timeout must be/);
    await assert.rejects(executeRemoteCommand({ host: "-oProxyCommand=bad", command: "true" }), /valid IP address or host alias/);
    await assert.rejects(copyFileToRemote({ host: "host.invalid", localPath: "file", remotePath: "/tmp/../etc/passwd" }), /Remote path must be/);
    await assert.rejects(copyFileFromRemote({ host: "host.invalid", localPath: "file", remotePath: "/tmp/a;touch-bad" }), /Remote path must be/);
    await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: " " }), /Remote command is required/);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test("SSH process timeout is enforced locally", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-ssh-timeout-"));
  const bin = join(directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "ssh"), `#!/usr/bin/env node
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  try {
    await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: "true", timeoutMs: 1_000 }), /failed \(timeout\)/);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});
