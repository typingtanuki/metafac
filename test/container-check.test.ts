import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

test("opt-in isolation restricts mounts, network, resources, capabilities, and credential forwarding", async () => {
  const tokenName = "METAFAC_CONTAINER_TEST_TOKEN";
  const previousToken = process.env[tokenName];
  process.env[tokenName] = "do-not-put-this-value-on-the-command-line";
  try {
    await writeFile(join(root, ".software-factory.json"), JSON.stringify({
      containerCheck: {
        image: "node:22",
        command: ["npm", "test"],
        isolation: {
          memoryMb: 1024,
          cpuCount: 1.5,
          pidsLimit: 64,
          mounts: [
            { source: "build", target: "/workspace/build", readOnly: false },
            { source: "fixtures", target: "/workspace/fixtures" },
          ],
          environmentCredentials: [tokenName],
        },
      },
    }));
    await writeFile(join(root, "build"), "");
    await writeFile(join(root, "fixtures"), "");
    let actualArgs: string[] = [];
    const result = await runConfiguredContainerCheck(root, { run: async (_file, args) => {
      actualArgs = args;
      return { exitCode: 0 };
    } });
    assert.equal(result?.passed, true);
    assert.deepEqual(actualArgs.slice(0, 16), [
      "run", "--rm", "--network", "none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--pids-limit", "64", "--memory", "1024m", "--cpus", "1.5", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
      "--mount",
    ]);
    assert.ok(actualArgs.includes(`type=bind,source=${root.replaceAll("\\", "/")},target=/workspace,readonly`));
    assert.ok(actualArgs.includes(`type=bind,source=${join(root, "build").replaceAll("\\", "/")},target=/workspace/build`));
    assert.ok(actualArgs.includes(`type=bind,source=${join(root, "fixtures").replaceAll("\\", "/")},target=/workspace/fixtures,readonly`));
    assert.ok(actualArgs.some((argument, index) => argument === "--env" && actualArgs[index + 1] === tokenName));
    assert.ok(!actualArgs.includes(process.env[tokenName]!));
    assert.ok(!actualArgs.includes("--privileged"));
  } finally {
    if (previousToken === undefined) delete process.env[tokenName];
    else process.env[tokenName] = previousToken;
  }
});

test("isolated checks can make only the selected workspace mount writable", async () => {
  let args: string[] = [];
  await runContainerCheck({
    repositoryPath: root,
    provider: "docker",
    image: "node:22",
    command: ["npm", "test"],
    isolation: { workspaceWritable: true },
  }, { run: async (_file, actualArgs) => {
    args = actualArgs;
    return { exitCode: 0 };
  } });
  assert.equal(args.includes(`type=bind,source=${root.replaceAll("\\", "/")},target=/workspace`), true);
  assert.equal(args.some((argument) => argument.includes("target=/workspace,readonly")), false);
  assert.ok(args.includes("--read-only"));
  assert.ok(args.includes("--network") && args[args.indexOf("--network") + 1] === "none");
});

test("isolated mounts reject paths escaping the repository, including symlink escapes", async () => {
  const outside = await mkdtemp(join(tmpdir(), "factory-container-outside-"));
  try {
    await symlink(outside, join(root, "escape"), "dir");
    let calls = 0;
    await assert.rejects(runContainerCheck({
      repositoryPath: root,
      provider: "docker",
      image: "node:22",
      command: ["npm", "test"],
      isolation: { mounts: [{ source: "escape", target: "/workspace/escape" }] },
    }, { run: async () => { calls++; return { exitCode: 0 }; } }), /mount source escapes repository root/);
    assert.equal(calls, 0);
  } finally {
    await rm(join(root, "escape"), { force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("isolated container options reject unsafe paths, invalid budgets, and unset credentials", async () => {
  const base = { repositoryPath: root, provider: "docker" as const, image: "node:22", command: ["npm", "test"], isolation: {} };
  const run = async (options: typeof base) => runContainerCheck(options, { run: async () => ({ exitCode: 0 }) });
  await assert.rejects(run({ ...base, isolation: { mounts: [{ source: "../outside", target: "/workspace/outside" }] } }), /mount source escapes repository root/);
  await assert.rejects(run({ ...base, isolation: { mounts: [{ source: ".", target: "/workspace/copy" }] } }), /repeats its root/);
  await assert.rejects(run({ ...base, isolation: { mounts: [{ source: "fixtures", target: "/etc" }] } }), /mount target must be a normalized path under/);
  await assert.rejects(run({ ...base, isolation: { memoryMb: 65_537 } }), /memoryMb must be an integer/);
  await assert.rejects(run({ ...base, isolation: { network: "host" } }), /network must be/);
  await assert.rejects(run({ ...base, isolation: { environmentCredentials: ["METAFAC_MISSING_CREDENTIAL"] } }), /is not set/);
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
