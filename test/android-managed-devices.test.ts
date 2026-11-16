import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { promisify } from "node:util";
import { runAndroidManagedDeviceTests, type ManagedAndroidDevice } from "../src/integrations/android-managed-devices.js";
import { ANDROID_MANAGED_DEVICE_RESULTS, createAndroidManagedDeviceTestStep } from "../src/workflow/steps/code/android-managed-devices.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "metafac-android-managed-device-"));
  await writeFile(join(root, ".gitignore"), "/build/\n/app/build/\n");
  await writeFile(join(root, "gradlew"), "local wrapper stub");
  await writeFile(join(root, "gradlew.bat"), "windows wrapper stub");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

function context(): WorkflowContext {
  return { id: "managed-device-test-run", workflowName: "Managed device tests", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

const localDevice: ManagedAndroidDevice = {
  name: "pixel2api30",
  task: ":app:pixel2api30DebugAndroidTest",
  profile: "Pixel 2",
  apiLevel: 30,
  systemImageSource: "aosp",
  abi: "x86_64",
  reportPaths: ["app/build/reports/androidTests/managedDevice/pixel2api30Debug/index.html"],
};
const firebaseDevice: ManagedAndroidDevice = {
  name: "ftlPixel3Api30",
  task: ":app:ftlPixel3Api30DebugAndroidTest",
  provider: "firebase-test-lab",
  profile: "Pixel3",
  apiLevel: 30,
  reportPaths: ["app/build/reports/androidTests/ftl/ftlPixel3Api30Debug/index.html"],
};

test("runs selected local and Test Lab Gradle tasks and retains device, SDK, provisioning, skip, and report evidence", async () => {
  const root = await repository();
  try {
    const calls: { file: string; args: string[]; cwd: string }[] = [];
    const result = await runAndroidManagedDeviceTests({ repositoryPath: root, devices: [localDevice, firebaseDevice] }, {
      async run(file, args, cwd) {
        calls.push({ file, args, cwd });
        if (args[0] === localDevice.task) {
          const report = join(root, localDevice.reportPaths[0]!);
          await mkdir(join(report, ".."), { recursive: true });
          await writeFile(report, "<html>instrumentation results</html>");
          return { exitCode: 0, stdout: `> Task ${localDevice.task}\nDownloading Android system image\nBUILD SUCCESSFUL\n` };
        }
        return { exitCode: 0, stdout: `> Task ${firebaseDevice.task} UP-TO-DATE\nBUILD SUCCESSFUL\n` };
      },
    });

    assert.equal(result.outcome, "passed");
    assert.equal(result.sourceStable, true);
    assert.deepEqual(calls.map(({ file, args, cwd }) => [file, args, cwd]), [
      [process.platform === "win32" ? "gradlew.bat" : "./gradlew", [localDevice.task, "--console=plain"], root],
      [process.platform === "win32" ? "gradlew.bat" : "./gradlew", [firebaseDevice.task, "--console=plain"], root],
    ]);
    assert.equal(result.devices[0]!.status, "executed");
    assert.deepEqual(result.devices[0]!.device, { ...localDevice, provider: "local" });
    assert.deepEqual(result.devices[0]!.sdkRequirements, [
      "platform-tools", "platforms;android-30", "emulator", "system-images;android-30;aosp;x86_64",
    ]);
    assert.equal(result.devices[0]!.provisioning, "observed");
    assert.deepEqual(result.devices[0]!.reports, [{ path: localDevice.reportPaths[0], exists: true }]);
    assert.equal(result.devices[1]!.status, "skipped");
    assert.deepEqual(result.devices[1]!.sdkRequirements, ["platform-tools", "platforms;android-30"]);
    assert.deepEqual(result.devices[1]!.reports, [{ path: firebaseDevice.reportPaths[0], exists: false }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when an executed managed-device task does not produce a requested report", async () => {
  const root = await repository();
  try {
    const result = await runAndroidManagedDeviceTests({ repositoryPath: root, devices: [localDevice] }, {
      async run() { return { exitCode: 0, stdout: `> Task ${localDevice.task}\nBUILD SUCCESSFUL\n` }; },
    });
    assert.equal(result.outcome, "failed");
    assert.equal(result.devices[0]!.status, "failed");
    assert.deepEqual(result.devices[0]!.reports, [{ path: localDevice.reportPaths[0], exists: false }]);
    assert.match(result.failure ?? "", /did not report an existing HTML test report/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("records unavailable devices, provisioning blockers, and tasks with no execution", async () => {
  const root = await repository();
  try {
    const unavailable = await runAndroidManagedDeviceTests({ repositoryPath: root, devices: [localDevice] }, {
      async run() { return { exitCode: 1, stdout: `Task '${localDevice.task}' not found in project.\n` }; },
    });
    assert.equal(unavailable.outcome, "no-available-devices");
    assert.equal(unavailable.devices[0]!.status, "unavailable");

    const blocked = await runAndroidManagedDeviceTests({ repositoryPath: root, devices: [localDevice] }, {
      async run(_file, _args, _cwd) {
        return { exitCode: 1, stdout: `> Task ${localDevice.task} FAILED\nSDK system image not installed\nBUILD FAILED\n` };
      },
    });
    assert.equal(blocked.outcome, "failed");
    assert.equal(blocked.devices[0]!.provisioning, "blocked");
    assert.equal(blocked.devices[0]!.status, "failed");

    const skipped = await runAndroidManagedDeviceTests({ repositoryPath: root, devices: [localDevice] }, {
      async run() { return { exitCode: 0, stdout: `> Task ${localDevice.task} SKIPPED\nBUILD SUCCESSFUL\n` }; },
    });
    assert.equal(skipped.outcome, "no-executed-devices");
    assert.equal(skipped.devices[0]!.status, "skipped");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow step records results and fails when selected devices did not execute", async () => {
  const root = await repository();
  try {
    const workflowContext = context();
    const step = createAndroidManagedDeviceTestStep([localDevice], {
      async run() { return { exitCode: 0, stdout: `> Task ${localDevice.task} FROM-CACHE\nBUILD SUCCESSFUL\n` }; },
    });
    await assert.rejects(async () => invokeAction(step.action!, { repositoryPath: root }, workflowContext), /no-executed-devices/u);
    const results = workflowContext.metadata.get(ANDROID_MANAGED_DEVICE_RESULTS) as { outcome: string; devices: { status: string }[] }[];
    assert.equal(results[0]!.outcome, "no-executed-devices");
    assert.equal(results[0]!.devices[0]!.status, "skipped");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects unsafe device configuration and report paths before Gradle runs", async () => {
  const root = await repository();
  try {
    let calls = 0;
    const runtime = { async run() { calls++; return { exitCode: 0, stdout: "" }; } };
    await assert.rejects(runAndroidManagedDeviceTests({
      repositoryPath: root,
      devices: [{ ...localDevice, apiLevel: 26 }],
    }, runtime), /API level/u);
    await assert.rejects(runAndroidManagedDeviceTests({
      repositoryPath: root,
      devices: [{ ...localDevice, reportPaths: ["../outside.html"] }],
    }, runtime), /inside the repository/u);
    await assert.rejects(runAndroidManagedDeviceTests({
      repositoryPath: root,
      devices: [{ ...localDevice, systemImageSource: undefined }],
    }, runtime), /system image source/u);
    assert.equal(calls, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
