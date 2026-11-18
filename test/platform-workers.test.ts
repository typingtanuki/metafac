import assert from "node:assert/strict";
import { test } from "node:test";
import { executeOnPlatformWorker, type PlatformWorker, type PlatformWorkerPool } from "../src/integrations/platform-workers.js";

const target = { os: "windows" as const, architecture: "arm64" as const };
const request = { executable: "gradlew", args: ["test"], workingDirectory: "C:/repo", timeoutMs: 10_000 };

function pool(worker: PlatformWorker | undefined, calls: string[] = []): PlatformWorkerPool {
  return {
    select: async (requested) => { assert.deepEqual(requested, target); return worker; },
    execute: async (id) => { calls.push(id); return { exitCode: 0, outputReference: "worker-log-1" }; },
  };
}

test("dispatches only after exact requested OS and architecture match", async () => {
  const calls: string[] = [];
  const worker = { id: "windows-arm", platform: target };
  const result = await executeOnPlatformWorker(pool(worker, calls), target, request);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(calls, ["windows-arm"]);
  assert.equal(result.outputReference, "worker-log-1");
});

test("unavailable or mismatched workers never receive the command", async () => {
  const calls: string[] = [];
  const unavailable = await executeOnPlatformWorker(pool(undefined, calls), target, request);
  assert.equal(unavailable.status, "unavailable");
  const mismatched = await executeOnPlatformWorker(pool({ id: "linux-x64", platform: { os: "linux", architecture: "x64" } }, calls), target, request);
  assert.equal(mismatched.status, "failed");
  assert.match(mismatched.reason ?? "", /not dispatched/);
  assert.deepEqual(calls, []);
});

test("nonzero worker exit is not reported as success", async () => {
  const result = await executeOnPlatformWorker({ select: async () => ({ id: "mac", platform: { os: "macos", architecture: "arm64" } }), execute: async () => ({ exitCode: 3 }) }, { os: "macos", architecture: "arm64" }, { ...request, workingDirectory: "/repo" });
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 3);
});
