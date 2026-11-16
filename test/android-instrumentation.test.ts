import assert from "node:assert/strict";
import { test } from "node:test";
import { runAndroidInstrumentationTests } from "../src/integrations/android-instrumentation.js";
import type { AndroidDeviceMutation } from "../src/integrations/android-adb.js";
import { createAndroidInstrumentationTestStep, ANDROID_INSTRUMENTATION_RESULTS } from "../src/workflow/steps/code/android-instrumentation.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const selection = {
  repositoryPath: process.cwd(),
  serials: ["emulator-5554"],
  testPackage: "com.example.app.test",
  runnerClass: "androidx.test.runner.AndroidJUnitRunner",
  testClass: "com.example.app.LoginTest#rejectsInvalidPassword",
  timeoutMs: 20_000,
};

function workflowContext(): WorkflowContext {
  return { id: "android-instrumentation", workflowName: "Android instrumentation", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

function commandResult(stdout: string) {
  return { exitCode: 0, stdout };
}

test("runs only selected serials and exact class filters with a bounded ADB timeout", async () => {
  const calls: { args: string[]; timeoutMs: number }[] = [];
  let authorized: readonly AndroidDeviceMutation[] = [];
  const result = await runAndroidInstrumentationTests(selection, async (requests) => {
    authorized = requests;
    return "allow";
  }, {
    async run(_file, args, _cwd, timeoutMs) {
      calls.push({ args, timeoutMs });
      return args[0] === "devices"
        ? commandResult(`List of devices attached
emulator-5554 device
emulator-5556 device`)
        : commandResult(`INSTRUMENTATION_STATUS: numtests=1
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS_CODE: 0
INSTRUMENTATION_CODE: -1`);
    },
  });

  assert.equal(result.outcome, "passed");
  assert.equal(result.devices[0]!.testsStarted, 1);
  assert.deepEqual(calls, [
    { args: ["devices"], timeoutMs: 15_000 },
    { args: ["-s", "emulator-5554", "shell", "am", "instrument", "-w", "-r", "-e", "class", selection.testClass, `${selection.testPackage}/${selection.runnerClass}`], timeoutMs: 20_000 },
  ]);
  assert.deepEqual(authorized, [{
    operation: "run-instrumentation",
    serial: "emulator-5554",
    testPackage: selection.testPackage,
    runnerClass: selection.runnerClass,
    testClass: selection.testClass,
  }]);
});

test("records bounded instrumentation timeouts as failed runs", async () => {
  const result = await runAndroidInstrumentationTests(selection, async () => "allow", {
    async run(_file, args) {
      return args[0] === "devices"
        ? commandResult("emulator-5554 device")
        : { exitCode: 124, timedOut: true, stdout: "partial instrumentation output" };
    },
  });
  assert.equal(result.outcome, "failed");
  assert.equal(result.devices[0]!.exitCode, 124);
  assert.match(result.devices[0]!.failure ?? "", /timed out/u);
});

test("instrumentation failures and zero-test results do not pass", async () => {
  const authorize = async () => "allow" as const;
  const failed = await runAndroidInstrumentationTests(selection, authorize, {
    async run(_file, args) {
      return args[0] === "devices"
        ? commandResult("emulator-5554 device")
        : commandResult(`INSTRUMENTATION_STATUS: numtests=1
INSTRUMENTATION_STATUS_CODE: 1
INSTRUMENTATION_STATUS_CODE: -2
There was 1 failure
FAILURES!!!
INSTRUMENTATION_CODE: -1`);
    },
  });
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.devices[0]!.status, "failed");
  assert.match(failed.failure ?? "", /instrumentation failed/u);

  const empty = await runAndroidInstrumentationTests(selection, authorize, {
    async run(_file, args) {
      return args[0] === "devices" ? commandResult("emulator-5554 device") : commandResult("INSTRUMENTATION_CODE: -1");
    },
  });
  assert.match(empty.devices[0]!.failure ?? "", /no tests executed/u);
});

test("requires all device-mutation authorization before instrumentation starts", async () => {
  const calls: string[][] = [];
  await assert.rejects(runAndroidInstrumentationTests({ ...selection, serials: ["one", "two"] }, async (requests) => {
    assert.equal(requests.length, 2);
    return "deny";
  }, {
    async run(_file, args) {
      calls.push(args);
      return commandResult(args[0] === "devices" ? "one\tdevice\ntwo\tdevice\n" : "");
    },
  }), /not authorized/u);
  assert.deepEqual(calls, [["devices"]]);
});

test("rejects whole-suite filters and invalid serial selections before ADB", async () => {
  let calls = 0;
  const runtime = { async run() { calls++; return commandResult(""); } };
  const authorize = async () => "allow" as const;
  await assert.rejects(runAndroidInstrumentationTests({ ...selection, testClass: "com.example.*" }, authorize, runtime), /fully qualified test class/u);
  await assert.rejects(runAndroidInstrumentationTests({ ...selection, timeoutMs: 1_800_001 }, authorize, runtime), /timeout must be/u);
  await assert.rejects(runAndroidInstrumentationTests({ ...selection, serials: ["one", "one"] }, authorize, runtime), /must be unique/u);
  assert.equal(calls, 0);
});

test("workflow step records results and fails if selected device tests fail", async () => {
  const context = workflowContext();
  const step = createAndroidInstrumentationTestStep({
    serials: selection.serials,
    testPackage: selection.testPackage,
    runnerClass: selection.runnerClass,
    testClass: selection.testClass,
    timeoutMs: selection.timeoutMs,
  }, async () => "allow", {
    async run(_file, args) {
      return args[0] === "devices" ? commandResult("emulator-5554 device") : { exitCode: 0, stdout: "INSTRUMENTATION_CODE: -1\n" };
    },
  });
  await assert.rejects(async () => invokeAction(step.action!, { repositoryPath: process.cwd() }, context), /no tests executed/u);
  const results = context.metadata.get(ANDROID_INSTRUMENTATION_RESULTS) as { outcome: string }[];
  assert.equal(results[0]!.outcome, "failed");
});
