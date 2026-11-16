import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runGoCoverage, runGoRaceTests, type GoTestOperationRuntime, type GoTestPlatform } from "../src/integrations/go-test-operations.js";

const platform: GoTestPlatform = { goos: "linux", goarch: "amd64" };
const testEvents = '{"Action":"pass","Package":"example.test/sample/pkg","Test":"TestValue"}\n';

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-go-testing-"));
  const module = join(root, "module");
  await mkdir(join(module, "pkg"), { recursive: true });
  await writeFile(join(module, "go.mod"), "module example.test/sample\n\ngo 1.23\n");
  await writeFile(join(module, "pkg", "sample.go"), "package sample\n\nfunc Value() int { return 1 }\n");
  await writeFile(join(module, "pkg", "sample_test.go"), "package sample\n\nimport \"testing\"\n\nfunc TestValue(t *testing.T) { if Value() != 1 { t.Fatal(\"wrong value\") } }\n");
  await mkdir(join(root, "artifacts"));
  return { root, module };
}

function runtimeFor(run: GoTestOperationRuntime["run"]): GoTestOperationRuntime {
  return { run };
}

function options(root: string) {
  return { repositoryPath: root, workspacePath: "module", packagePatterns: ["./pkg/..."], buildTags: ["integration"], platform };
}

test("Go race tests enforce native host and pass explicit race/package/tag scope", async () => {
  const { root } = await repository();
  const calls: { args: string[]; cwd: string; timeoutMs: number; env: { GOOS: string; GOARCH: string } }[] = [];
  try {
    const result = await runGoRaceTests(options(root), runtimeFor(async (_file, args, cwd, timeoutMs, env) => {
      calls.push({ args, cwd, timeoutMs, env });
      return args[0] === "env"
        ? { exitCode: 0, stdout: "linux\namd64\n" }
        : { exitCode: 0, stdout: testEvents };
    }));
    assert.equal(result.passed, true);
    assert.equal(result.operation, "race");
    assert.equal(result.executedTestCount, 1);
    assert.equal(result.failedTestCount, 0);
    assert.deepEqual(calls.map(({ args }) => args), [
      ["env", "GOHOSTOS", "GOHOSTARCH"],
      ["test", "-json", "-race", "-tags=integration", "./pkg/..."],
    ]);
    assert.ok(calls.every((call) => call.cwd === join(root, "module") && call.timeoutMs > 0));
    assert.deepEqual(calls[1]?.env, { GOOS: "linux", GOARCH: "amd64" });
    assert.deepEqual(result.scope.packagePatterns, ["./pkg/..."]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go race tests refuse cross-platform execution and report test failures", async () => {
  const { root } = await repository();
  try {
    let testCommandCalled = false;
    const mismatch = await runGoRaceTests({ ...options(root), platform: { goos: "windows", goarch: "amd64" } }, runtimeFor(async (_file, args) => {
      return args[0] === "env" ? { exitCode: 0, stdout: "linux\namd64\n" } : (testCommandCalled = true, { exitCode: 0, stdout: testEvents });
    }));
    assert.equal(mismatch.failure, "platform-mismatch");
    assert.equal(testCommandCalled, false);

    const failed = await runGoRaceTests(options(root), runtimeFor(async (_file, args) => args[0] === "env"
      ? { exitCode: 0, stdout: "linux\namd64\n" }
      : { exitCode: 1, stdout: '{"Action":"fail","Package":"example.test/sample/pkg","Test":"TestValue"}\n' }));
    assert.equal(failed.passed, false);
    assert.equal(failed.failure, "command-failed");
    assert.equal(failed.executedTestCount, 1);
    assert.equal(failed.failedTestCount, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go coverage returns profile digest and aggregate block evidence without source paths", async () => {
  const { root } = await repository();
  const profile = "mode: set\nmodule/pkg/sample.go:3.1,3.25 1 1\nmodule/pkg/sample.go:5.1,5.10 2 0\n";
  try {
    const result = await runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/coverage.out" }, runtimeFor(async (_file, args, cwd) => {
      if (args[0] === "env") return { exitCode: 0, stdout: "linux\namd64\n" };
      const outputArgument = args.find((argument) => argument.startsWith("-coverprofile="));
      assert.ok(outputArgument);
      await writeFile(outputArgument.slice("-coverprofile=".length), profile);
      assert.equal(cwd, join(root, "module"));
      return { exitCode: 0, stdout: testEvents };
    }));
    assert.equal(result.passed, true);
    assert.deepEqual(result.coverageProfile, {
      path: "artifacts/coverage.out",
      sha256: "6bce7a12446ac25cbaba9a620834318930f92ebd4d810100e726adfa387de739",
      byteLength: Buffer.byteLength(profile),
      blockCount: 2,
      coveredBlockCount: 1,
    });
    assert.equal(result.executedTestCount, 1);
    assert.equal(JSON.stringify(result).includes("sample.go"), false);
    assert.equal(await readFile(join(root, "artifacts/coverage.out"), "utf8"), profile);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go coverage rejects output traversal and collisions; removes an empty failed profile", async () => {
  const { root } = await repository();
  try {
    await assert.rejects(runGoCoverage({ ...options(root), coverageProfilePath: "../outside.out" }, runtimeFor(async () => ({ exitCode: 0 }))), /stay inside/);
    await assert.rejects(runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/invalid-timeout.out", timeoutMs: 0 }, runtimeFor(async () => ({ exitCode: 0 }))), /timeoutMs/);
    await assert.rejects(readFile(join(root, "artifacts/invalid-timeout.out")));
    await writeFile(join(root, "artifacts/existing.out"), "keep");
    await assert.rejects(runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/existing.out" }, runtimeFor(async () => ({ exitCode: 0 }))), /refusing to overwrite/);

    const invalidProfile = await runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/invalid.out" }, runtimeFor(async (_file, args) => {
      if (args[0] === "env") return { exitCode: 0, stdout: "linux\namd64\n" };
      const outputArgument = args.find((argument) => argument.startsWith("-coverprofile="));
      assert.ok(outputArgument);
      await writeFile(outputArgument.slice("-coverprofile=".length), "not a profile\n");
      return { exitCode: 0, stdout: testEvents };
    }));
    assert.equal(invalidProfile.failure, "coverage-profile-invalid");
    await assert.rejects(readFile(join(root, "artifacts/invalid.out")));

    const oversizedProfile = await runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/oversized.out" }, runtimeFor(async (_file, args) => {
      if (args[0] === "env") return { exitCode: 0, stdout: "linux\namd64\n" };
      const outputArgument = args.find((argument) => argument.startsWith("-coverprofile="));
      assert.ok(outputArgument);
      await truncate(outputArgument.slice("-coverprofile=".length), 64 * 1024 * 1024 + 1);
      return { exitCode: 0, stdout: testEvents };
    }));
    assert.equal(oversizedProfile.failure, "coverage-profile-invalid");
    await assert.rejects(readFile(join(root, "artifacts/oversized.out")));

    const result = await runGoCoverage({ ...options(root), coverageProfilePath: "artifacts/failed.out" }, runtimeFor(async (_file, args) => args[0] === "env"
      ? { exitCode: 0, stdout: "linux\namd64\n" }
      : { exitCode: 1, stdout: "not json\n" }));
    assert.equal(result.failure, "command-failed");
    await assert.rejects(readFile(join(root, "artifacts/failed.out")));
    assert.equal(await readFile(join(root, "artifacts/existing.out"), "utf8"), "keep");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Go race failures distinguish missing tools, timeout, malformed output, and unsafe scope", async () => {
  const { root } = await repository();
  try {
    const unavailable = await runGoRaceTests(options(root), runtimeFor(async () => ({ exitCode: null, launchErrorCode: "ENOENT" })));
    assert.equal(unavailable.failure, "tool-unavailable");
    const timedOut = await runGoRaceTests(options(root), runtimeFor(async (_file, args) => args[0] === "env"
      ? { exitCode: 0, stdout: "linux\namd64\n" }
      : { exitCode: null, timedOut: true }));
    assert.equal(timedOut.failure, "timed-out");
    const malformed = await runGoRaceTests(options(root), runtimeFor(async (_file, args) => args[0] === "env"
      ? { exitCode: 0, stdout: "linux\namd64\n" }
      : { exitCode: 0, stdout: "not-json" }));
    assert.equal(malformed.failure, "invalid-output");
    await assert.rejects(runGoRaceTests({ ...options(root), packagePatterns: ["--race"] }, runtimeFor(async () => ({ exitCode: 0 }))), /packagePatterns/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
