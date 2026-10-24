import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { checkSshReadiness, copyFileFromRemote, copyFileToRemote, executeRemoteCommand, type SshProcessRunner } from "../src/integrations/ssh.js";
import { sshWorkflow } from "../examples/ssh-workflow.js";

test("SSH uses strict host-key checking, existing credentials, bounded arguments, and POSIX/Windows paths", async () => {
  const calls: Array<{ binary: string; args: string[]; options: { timeout: number; maxBuffer: number; windowsHide: true } }> = [];
  const runner: SshProcessRunner = async (binary, args, options) => {
    calls.push({ binary, args, options });
    return { stdout: binary.startsWith("ssh") ? "remote output\n" : "", stderr: "" };
  };
  const command = "printf 'literal; command'";
  const result = await executeRemoteCommand({ host: "host.invalid", username: "factory", port: 2222, timeoutMs: 5_000, command }, runner);
  assert.deepEqual(result, { stdout: "remote output\n", stderr: "" });
  await checkSshReadiness({ host: "host.invalid" }, runner);
  await copyFileToRemote({ host: "host.invalid", localPath: "./file $(not-a-shell).txt", remotePath: "/tmp/file.txt" }, runner);
  await copyFileFromRemote({ host: "host.invalid", localPath: "./downloaded file.txt", remotePath: "C:/Windows/System32/file.txt" }, runner);

  const sshCall = calls[0]!;
  assert.equal(sshCall.binary, process.platform === "win32" ? "ssh.exe" : "ssh");
  assert.ok(sshCall.args.includes("StrictHostKeyChecking=yes"));
  assert.ok(sshCall.args.includes("BatchMode=yes"));
  assert.ok(sshCall.args.includes("ForwardAgent=no"));
  assert.ok(sshCall.args.includes("ConnectTimeout=5"));
  assert.ok(!sshCall.args.includes("-i"));
  assert.deepEqual(sshCall.args.slice(-2), ["factory@host.invalid", command]);
  assert.equal(calls[0]!.options.timeout, 5_000);
  assert.equal(calls[0]!.options.windowsHide, true);
  assert.deepEqual(calls[1]!.args.slice(-2), ["host.invalid", "exit 0"]);
  assert.equal(calls[2]!.binary, process.platform === "win32" ? "scp.exe" : "scp");
  assert.deepEqual(calls[2]!.args.slice(-2), [resolve("./file $(not-a-shell).txt"), "host.invalid:/tmp/file.txt"]);
  assert.deepEqual(calls[3]!.args.slice(-2), ["host.invalid:C:/Windows/System32/file.txt", resolve("./downloaded file.txt")]);
  assert.ok(calls[2]!.args.includes("StrictHostKeyChecking=yes"));
  assert.equal(sshWorkflow.steps.length, 4);
});

test("SSH failures are sanitized, timeouts are bounded, and unsafe values are rejected", async () => {
  const failingRunner: SshProcessRunner = async () => {
    throw Object.assign(new Error("private credential text"), { code: 255, stderr: "secret data" });
  };
  await assert.rejects(checkSshReadiness({ host: "host.invalid" }, failingRunner), (error: Error) => {
    assert.match(error.message, /failed \(255\)/);
    assert.doesNotMatch(error.message, /private credential text|secret data/);
    return true;
  });

  const timeoutRunner: SshProcessRunner = async (_binary, _args, options) => {
    assert.equal(options.timeout, 1_000);
    throw Object.assign(new Error("timeout"), { killed: true });
  };
  await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: "true", timeoutMs: 1_000 }, timeoutRunner), /failed \(timeout\)/);
  await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: "true", timeoutMs: 300_001 }), /timeout must be/);
  await assert.rejects(executeRemoteCommand({ host: "-oProxyCommand=bad", command: "true" }), /valid IP address or host alias/);
  await assert.rejects(copyFileToRemote({ host: "host.invalid", localPath: "file", remotePath: "/tmp/../etc/passwd" }), /Remote path must be/);
  await assert.rejects(copyFileToRemote({ host: "host.invalid", localPath: "file", remotePath: "C:/Program Files/file.txt" }), /Remote path must be/);
  await assert.rejects(executeRemoteCommand({ host: "host.invalid", command: " " }), /Remote command is required/);
});
