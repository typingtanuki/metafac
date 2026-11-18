import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createLocalExecutionProvider,
  createRemoteExecutionProvider,
  selectExecutionProvider,
  type ExecutionRequest,
} from "../src/integrations/execution-providers.js";

const request: ExecutionRequest = {
  workItemId: "123e4567-e89b-42d3-a456-426614174000",
  executable: process.execPath,
  args: ["-e", "process.stdout.write('provider-ok')"],
  workingDirectory: process.cwd(),
  timeoutMs: 10_000,
};

test("local provider runs the explicit command and retains its output", async () => {
  const result = await createLocalExecutionProvider().execute(request);
  assert.equal(result.provider, "local");
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.exitCode, 0);
  assert.ok(result.outputFile);
  assert.match(await readFile(result.outputFile, "utf8"), /provider-ok/);
});

test("remote provider forwards the request and returns transport evidence", async () => {
  let received: ExecutionRequest | undefined;
  const provider = createRemoteExecutionProvider(async (value) => {
    received = value;
    return { exitCode: 0, outputReference: "remote-log:abc" };
  });
  const result = await provider.execute(request);
  assert.deepEqual(received, request);
  assert.equal(result.provider, "remote");
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.outputReference, "remote-log:abc");
});

test("provider selection fails closed instead of choosing another provider", () => {
  const local = createLocalExecutionProvider();
  assert.throws(
    () => selectExecutionProvider("remote", { local }),
    /Selected execution provider "remote" is unavailable; no fallback was attempted/,
  );
});

test("unreachable remote provider fails without invoking a local provider", async () => {
  let localCalled = false;
  const local = {
    id: "local" as const,
    async execute() {
      localCalled = true;
      throw new Error("must not run");
    },
  };
  const remote = createRemoteExecutionProvider(async () => { throw new Error("connection refused"); });
  await assert.rejects(selectExecutionProvider("remote", { local, remote }).execute(request), /Selected remote execution provider is unavailable; no fallback was attempted/);
  assert.equal(localCalled, false);
});

test("remote responses are validated before becoming execution evidence", async () => {
  const remote = createRemoteExecutionProvider(async () => ({ exitCode: "0" }));
  await assert.rejects(remote.execute(request));
});

test("local provider reports a missing executable as unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "metafac-provider-test-"));
  try {
    const result = await createLocalExecutionProvider().execute({ ...request, executable: join(directory, "missing") });
    assert.equal(result.outcome, "unavailable");
    assert.equal(result.exitCode, 127);
    assert.equal(result.launchErrorCode, "ENOENT");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
