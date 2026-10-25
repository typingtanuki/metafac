import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { runConfiguredContainerCheck, runContainerCheck } from "../src/integrations/container-check.js";

const root = await mkdtemp(join(tmpdir(), "factory-container-check-"));
after(() => rm(root, { recursive: true, force: true }));

test("container check auto-detects Docker and passes arguments without a shell", async () => {
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ containerCheck: { image: "node:22", command: ["npm", "test", "--", "a b"] } }));
  const calls: { file: string; args: string[]; cwd: string; timeout: number }[] = [];
  const result = await runConfiguredContainerCheck(root, { run: async (file, args, cwd, timeout) => {
    calls.push({ file, args, cwd, timeout });
    return { exitCode: 0 };
  } });
  assert.equal(result?.provider, "docker");
  assert.equal(result?.passed, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]?.args, ["version"]);
  assert.deepEqual(calls[1]?.args, ["run", "--rm", "--mount", `type=bind,source=${root.replaceAll("\\", "/")},target=/workspace`, "--workdir", "/workspace", "node:22", "npm", "test", "--", "a b"]);
  assert.equal(calls[1]?.cwd, root);
  assert.equal(calls[1]?.timeout, 120_000);
});

test("runtime detection falls back to Podman and command failures remain failed results", async () => {
  const calls: string[] = [];
  const result = await runContainerCheck({ repositoryPath: root, image: "example.test/project:1", command: ["./test.sh"] }, { run: async (file, args) => {
    calls.push(`${file} ${args[0]}`);
    return file === "docker" ? { exitCode: 1, stderr: "daemon unavailable" } : { exitCode: args[0] === "version" ? 0 : 42, stderr: "test command failed" };
  } });
  assert.deepEqual(calls, ["docker version", "podman version", "podman run"]);
  assert.equal(result.provider, "podman");
  assert.equal(result.passed, false);
  assert.equal(result.exitCode, 42);
  assert.match(result.summary, /podman container check failed/);
  assert.match(result.summary, /test command failed/);
});

test("explicit runtime skips detection and missing runtimes fail closed", async () => {
  let calls = 0;
  const explicit = await runContainerCheck({ repositoryPath: root, provider: "podman", image: "alpine:3.20", command: ["true"] }, { run: async (file) => {
    calls++;
    assert.equal(file, "podman");
    return { exitCode: 0 };
  } });
  assert.equal(explicit.passed, true);
  assert.equal(calls, 1);
  await assert.rejects(runContainerCheck({ repositoryPath: root, image: "alpine:3.20", command: ["true"] }, { run: async (file) => { throw new Error(`${file} is not installed`); } }), /Neither Docker nor Podman/);
});

test("container configuration and unsafe inputs are rejected", async () => {
  await rm(join(root, ".software-factory.json"), { force: true });
  assert.equal(await runConfiguredContainerCheck(root), undefined);
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ containerCheck: { image: "--privileged", command: ["true"] } }));
  await assert.rejects(runConfiguredContainerCheck(root), /valid image reference/);
  await assert.rejects(runContainerCheck({ repositoryPath: root, image: "alpine", command: ["bad\0arg"] }), /non-empty argument strings/);
  await assert.rejects(runContainerCheck({ repositoryPath: root, image: "alpine", command: ["true"], timeoutMs: 301_000 }), /timeout must be between/);
});
