import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  inspectAndroidApk,
  type AndroidApkInspectionRuntime,
} from "../src/integrations/android-apk-inspection.js";
import type { CommandOutput } from "../src/integrations/command-output.js";
import {
  ANDROID_APK_INSPECTION_RESULTS,
  createAndroidApkInspectionStep,
} from "../src/workflow/steps/code/android-apk-inspection.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const certificateSha256 = "ab".repeat(32);
const output = (tail: string[], fields: Partial<CommandOutput> = {}): CommandOutput => ({
  exitCode: 0,
  outputFile: "/tmp/apk-tool.log",
  lineCount: tail.length,
  tail,
  ...fields,
});

async function fixture(run: NonNullable<AndroidApkInspectionRuntime["run"]> = async (options) => {
  const args = options.args;
  if (options.file === "apkanalyzer" && args[0] === "apk") return output(["com.example.app 42 1.4.2"]);
  if (options.file === "apkanalyzer" && args[0] === "manifest") return output(["<manifest package=\"com.example.app\">"]);
  return output([`Signer #1 certificate SHA-256 digest: ${certificateSha256}`]);
}) {
  const root = await mkdtemp(join(tmpdir(), "metafac-apk-inspection-"));
  const apkPath = join(root, "app.apk");
  await writeFile(apkPath, "apk bytes");
  return { root, apkPath, runtime: { run }, async cleanup() { await rm(root, { recursive: true, force: true }); } };
}

function workflowContext(): WorkflowContext {
  return { id: "android-apk-inspection", workflowName: "APK inspection", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("binds package, version, manifest, and signature evidence to the APK digest", async () => {
  const testFixture = await fixture();
  try {
    const calls: { file: string; args: readonly string[] }[] = [];
    const runtime: AndroidApkInspectionRuntime = { async run(options) { calls.push({ file: options.file, args: options.args }); return testFixture.runtime.run!(options); } };
    const result = await inspectAndroidApk({ repositoryPath: testFixture.root, apkPath: "app.apk" }, runtime);

    assert.equal(result.artifactSha256, createHash("sha256").update(await readFile(testFixture.apkPath)).digest("hex"));
    assert.equal(result.packageName, "com.example.app");
    assert.equal(result.versionCode, "42");
    assert.equal(result.versionName, "1.4.2");
    assert.equal(result.signatureVerified, true);
    assert.equal(result.publisherIdentity, "not-assessed");
    assert.deepEqual(result.signerCertificateSha256, [certificateSha256]);
    assert.deepEqual(calls.map(({ file, args }) => [file, ...args.slice(0, 2)]), [
      ["apkanalyzer", "apk", "summary"],
      ["apkanalyzer", "manifest", "print"],
      ["apksigner", "verify", "--print-certs"],
    ]);
  } finally {
    await testFixture.cleanup();
  }
});

test("reports invalid signatures and the workflow step fails while retaining evidence", async () => {
  const testFixture = await fixture(async (options) => {
    if (options.file === "apkanalyzer" && options.args[0] === "apk") return output(["com.example.app 1 1.0"]);
    if (options.file === "apkanalyzer") return output(["</manifest>"], { outputFile: "/tmp/manifest.log", lineCount: 2 });
    return output(["DOES NOT VERIFY"], { exitCode: 1, outputFile: "/tmp/signature.log" });
  });
  try {
    const workflowContextValue = workflowContext();
    const step = createAndroidApkInspectionStep({ apkPath: "app.apk" }, testFixture.runtime);
    await assert.rejects(
      Promise.resolve(invokeAction(step.action!, { repositoryPath: testFixture.root }, workflowContextValue)),
      /signature verification failed/u,
    );
    const results = workflowContextValue.metadata.get(ANDROID_APK_INSPECTION_RESULTS) as Array<{ signatureVerified: boolean; signatureOutputFile?: string }>;
    assert.equal(results[0]!.signatureVerified, false);
    assert.equal(results[0]!.signatureOutputFile, "/tmp/signature.log");
  } finally {
    await testFixture.cleanup();
  }
});

test("rejects APK paths outside the repository and changed artifacts", async () => {
  const testFixture = await fixture(async (options) => {
    if (options.file === "apkanalyzer" && options.args[0] === "apk") return output(["com.example.app 1 1.0"]);
    if (options.file === "apkanalyzer" && options.args[0] === "manifest") {
      await writeFile(testFixture.apkPath, "changed while inspecting");
      return output(["<manifest />"]);
    }
    return output([]);
  });
  const outsideDirectory = await mkdtemp(join(tmpdir(), "metafac-apk-outside-"));
  const outside = join(outsideDirectory, "outside.apk");
  await writeFile(outside, "outside apk");
  try {
    await assert.rejects(inspectAndroidApk({ repositoryPath: testFixture.root, apkPath: outside }, testFixture.runtime), /inside the repository/u);
    await assert.rejects(inspectAndroidApk({ repositoryPath: testFixture.root, apkPath: "app.apk" }, testFixture.runtime), /changed during inspection/u);
  } finally {
    await testFixture.cleanup();
    await rm(outsideDirectory, { recursive: true, force: true });
  }
});

test("rejects missing APKs and invalid timeouts before running tools", async () => {
  const testFixture = await fixture(async () => { throw new Error("tool must not run"); });
  try {
    await assert.rejects(inspectAndroidApk({ repositoryPath: testFixture.root, apkPath: "missing.apk" }, testFixture.runtime), /missing or unreadable/u);
    await assert.rejects(inspectAndroidApk({ repositoryPath: testFixture.root, apkPath: "app.apk", timeoutMs: 300_001 }, testFixture.runtime), /timeout must be/u);
  } finally {
    await testFixture.cleanup();
  }
});
