import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  buildAndroidApkSet,
  installAndroidApkSet,
  type AndroidApkSetRuntime,
} from "../src/integrations/android-app-bundle.js";
import type { AndroidApkSetSigningRequest } from "../src/integrations/android-app-bundle.js";
import type { AndroidDeviceMutation, AndroidDeviceRuntime } from "../src/integrations/android-adb.js";
import type { CommandOutput } from "../src/integrations/command-output.js";
import {
  ANDROID_APK_SET_BUILD_RESULTS,
  createAndroidApkSetBuildStep,
} from "../src/workflow/steps/code/android-app-bundle.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const output = (fields: Partial<CommandOutput> = {}): CommandOutput => ({
  exitCode: 0,
  outputFile: "/tmp/bundletool.log",
  lineCount: 1,
  tail: ["completed"],
  ...fields,
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-app-bundle-"));
  const bundlePath = join(root, "app.aab");
  const deviceSpecPath = join(root, "device.json");
  const outputPath = join(root, "device.apks");
  await writeFile(bundlePath, "bundle bytes");
  await writeFile(deviceSpecPath, JSON.stringify({ supportedAbis: ["arm64-v8a"], supportedLocales: ["en"], screenDensity: 420, sdkVersion: 35 }));
  return {
    root,
    bundlePath,
    deviceSpecPath,
    outputPath,
    async cleanup() { await rm(root, { recursive: true, force: true }); },
  };
}

function workflowContext(): WorkflowContext {
  return { id: "android-apk-set", workflowName: "Android APK set", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("builds a device-specific APK set only after signing authorization and binds its digests", async () => {
  const value = await fixture();
  try {
    const calls: { file: string; args: readonly string[] }[] = [];
    let authorized: unknown;
    const runtime: AndroidApkSetRuntime = { async run(options) {
      calls.push({ file: options.file, args: options.args });
      await writeFile(value.outputPath, "apk set bytes");
      return output();
    } };
    const result = await buildAndroidApkSet({
      repositoryPath: value.root,
      bundlePath: "app.aab",
      deviceSpecPath: "device.json",
      outputPath: "device.apks",
      signing: { mode: "debug" },
    }, async (request) => { authorized = request; return "allow"; }, runtime);

    assert.deepEqual(calls, [{ file: "bundletool", args: [
      "build-apks",
      `--bundle=${value.bundlePath}`,
      `--output=${value.outputPath}`,
      `--device-spec=${value.deviceSpecPath}`,
    ] }]);
    assert.equal(result.bundleSha256, createHash("sha256").update(await readFile(value.bundlePath)).digest("hex"));
    assert.equal(result.deviceSpecSha256, createHash("sha256").update(await readFile(value.deviceSpecPath)).digest("hex"));
    assert.equal(result.apkSetSha256, createHash("sha256").update(await readFile(value.outputPath)).digest("hex"));
    assert.equal(result.signingMode, "debug");
    assert.equal((authorized as { operation: string }).operation, "build-and-sign-apk-set");
  } finally {
    await value.cleanup();
  }
});

test("uses file-backed custom signing credentials and never places password contents in arguments", async () => {
  const value = await fixture();
  try {
    const keystorePath = join(value.root, "release.jks");
    const keystorePasswordFile = join(value.root, "keystore.pass");
    const keyPasswordFile = join(value.root, "key.pass");
    await writeFile(keystorePath, "keystore");
    await writeFile(keystorePasswordFile, "secret-keystore-password");
    await writeFile(keyPasswordFile, "secret-key-password");
    let args: readonly string[] = [];
    let authorizedSigning: AndroidApkSetSigningRequest | undefined;
    await buildAndroidApkSet({
      repositoryPath: value.root,
      bundlePath: "app.aab",
      deviceSpecPath: "device.json",
      outputPath: "device.apks",
      signing: { mode: "keystore", keystorePath, keyAlias: "release", keystorePasswordFile, keyPasswordFile },
    }, async (request) => { authorizedSigning = request; return "allow"; }, {
      async run(options) { args = options.args; await writeFile(value.outputPath, "apk set"); return output(); },
    });

    assert.deepEqual(authorizedSigning?.signing, {
      mode: "keystore",
      keystorePath,
      keyAlias: "release",
      keystorePasswordFile,
      keyPasswordFile,
    });
    assert.ok(args.includes(`--ks=${keystorePath}`));
    assert.ok(args.includes(`--ks-pass=file:${keystorePasswordFile}`));
    assert.ok(args.includes(`--key-pass=file:${keyPasswordFile}`));
    assert.equal(args.includes("secret-keystore-password"), false);
    assert.equal(args.includes("secret-key-password"), false);
  } finally {
    await value.cleanup();
  }
});

test("denies signing before command execution and rejects changed bundle inputs", async () => {
  const value = await fixture();
  try {
    let calls = 0;
    const runtime: AndroidApkSetRuntime = { async run() { calls++; await writeFile(value.outputPath, "partial"); return output(); } };
    const options = { repositoryPath: value.root, bundlePath: "app.aab", deviceSpecPath: "device.json", outputPath: "device.apks", signing: { mode: "debug" } as const };
    await assert.rejects(buildAndroidApkSet(options, async () => "deny", runtime), /not authorized/u);
    assert.equal(calls, 0);
    await assert.rejects(buildAndroidApkSet(options, async () => {
      await writeFile(value.bundlePath, "changed during authorization");
      return "allow";
    }, runtime), /changed after signing authorization/u);
    assert.equal(calls, 0);
    await assert.rejects(buildAndroidApkSet(options, async () => "allow", {
      async run() { await writeFile(value.bundlePath, "changed bundle"); await writeFile(value.outputPath, "partial"); return output(); },
    }), /changed during APK-set generation/u);
  } finally {
    await value.cleanup();
  }
});

test("installs one selected connected APK set only after device authorization", async () => {
  const value = await fixture();
  try {
    await writeFile(value.outputPath, "apk set bytes");
    const calls: string[][] = [];
    const bundleRuntime: AndroidApkSetRuntime = { async run(options) { calls.push([...options.args]); return output(); } };
    const deviceRuntime: AndroidDeviceRuntime = { async run(_file, args) {
      return { exitCode: 0, stdout: args[0] === "devices" ? "List of devices attached\nemulator-5554 device\n" : "" };
    } };
    let authorized: readonly AndroidDeviceMutation[] = [];
    const result = await installAndroidApkSet({ repositoryPath: value.root, apkSetPath: "device.apks", serial: "emulator-5554" }, async (requests) => {
      authorized = requests;
      return "allow";
    }, bundleRuntime, deviceRuntime);

    assert.deepEqual(calls, [["install-apks", `--apks=${value.outputPath}`, "--device-id=emulator-5554"]]);
    assert.deepEqual(authorized, [{ operation: "install-apks", serial: "emulator-5554", apksPath: value.outputPath, apksSha256: result.apkSetSha256 }]);
    assert.equal(result.serial, "emulator-5554");
  } finally {
    await value.cleanup();
  }
});

test("denied or unavailable installs fail before bundletool mutates a device", async () => {
  const value = await fixture();
  try {
    await writeFile(value.outputPath, "apk set bytes");
    let installs = 0;
    const runtime: AndroidApkSetRuntime = { async run() { installs++; return output(); } };
    const deviceRuntime: AndroidDeviceRuntime = { async run() { return { exitCode: 0, stdout: "emulator-5554 device\n" }; } };
    await assert.rejects(installAndroidApkSet({ repositoryPath: value.root, apkSetPath: "device.apks", serial: "emulator-5554" }, async () => "deny", runtime, deviceRuntime), /not authorized/u);
    await assert.rejects(installAndroidApkSet({ repositoryPath: value.root, apkSetPath: "device.apks", serial: "missing" }, async () => "allow", runtime, deviceRuntime), /not connected and authorized/u);
    await assert.rejects(installAndroidApkSet({ repositoryPath: value.root, apkSetPath: "device.apks", serial: "emulator-5554" }, async () => {
      await writeFile(value.outputPath, "changed after approval");
      return "allow";
    }, runtime, deviceRuntime), /changed after installation authorization/u);
    assert.equal(installs, 0);
  } finally {
    await value.cleanup();
  }
});

test("refuses to overwrite an existing APK-set output", async () => {
  const value = await fixture();
  try {
    await writeFile(value.outputPath, "existing output");
    let authorizations = 0;
    await assert.rejects(buildAndroidApkSet({
      repositoryPath: value.root,
      bundlePath: "app.aab",
      deviceSpecPath: "device.json",
      outputPath: "device.apks",
      signing: { mode: "debug" },
    }, async () => { authorizations++; return "allow"; }, { async run() { throw new Error("tool must not run"); } }), /already exists/u);
    assert.equal(authorizations, 0);
    assert.equal(await readFile(value.outputPath, "utf8"), "existing output");
    await assert.rejects(buildAndroidApkSet({
      repositoryPath: value.root,
      bundlePath: "app.aab",
      deviceSpecPath: "device.json",
      outputPath: "../outside.apks",
      signing: { mode: "debug" },
    }, async () => { authorizations++; return "allow"; }, { async run() { throw new Error("tool must not run"); } }), /output directory must resolve inside/u);
  } finally {
    await value.cleanup();
  }
});

test("workflow build step records the digest-bound signing result", async () => {
  const value = await fixture();
  try {
    const context = workflowContext();
    const step = createAndroidApkSetBuildStep({ bundlePath: "app.aab", deviceSpecPath: "device.json", outputPath: "device.apks", signing: { mode: "debug" } }, async () => "allow", {
      async run() { await writeFile(value.outputPath, "apk set bytes"); return output(); },
    });
    await invokeAction(step.action!, { repositoryPath: value.root }, context);
    const results = context.metadata.get(ANDROID_APK_SET_BUILD_RESULTS) as Array<{ apkSetSha256: string }>;
    assert.equal(results[0]!.apkSetSha256, createHash("sha256").update(await readFile(value.outputPath)).digest("hex"));
  } finally {
    await value.cleanup();
  }
});
