import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createJpackageInstaller,
  jpackageInstallerTypeForPlatform,
  verifyJarSignature,
  type JavaArtifactsRuntime,
} from "../src/integrations/java-artifacts.js";
import type { CommandOutput } from "../src/integrations/command-output.js";
import {
  createJarSignatureVerificationStep,
  createJpackageInstallerStep,
  JAVA_JAR_SIGNATURE_RESULTS,
  JPACKAGE_INSTALLER_RESULTS,
} from "../src/workflow/steps/code/java-artifacts.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

function commandResult(lines: string[], fields: Partial<CommandOutput> = {}): CommandOutput {
  return { exitCode: 0, outputFile: "/tmp/java-artifact.log", lineCount: lines.length, tail: lines, ...fields };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-java-artifacts-"));
  const input = join(root, "input");
  await mkdir(input);
  await writeFile(join(input, "app.jar"), "jar content");
  return { root, input, async cleanup() { await rm(root, { recursive: true, force: true }); } };
}

function workflowContext(): WorkflowContext {
  return { id: "java-artifacts", workflowName: "Java artifacts", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

function jpackageSelection(format: "exe" | "msi" | "dmg" | "pkg" | "deb" | "rpm", destinationDirectory = "installer-output") {
  return {
    inputDirectory: "input",
    mainJar: "app.jar",
    appName: "ExampleApp",
    appVersion: "1.2.3",
    mainClass: "com.example.Main",
    destinationDirectory,
    format,
  };
}

test("verifies signed JAR evidence with fixed verification-only arguments", async () => {
  const testFixture = await fixture();
  try {
    let invocation: { file: string; args: readonly string[]; cwd: string; timeoutMs?: number } | undefined;
    const runtime: JavaArtifactsRuntime = { async run(options) {
      invocation = { file: options.file, args: options.args, cwd: options.cwd, timeoutMs: options.timeoutMs };
      return commandResult(["sm      1234 ... META-INF/TEST.SF", "jar verified."]);
    } };
    const result = await verifyJarSignature({ repositoryPath: testFixture.root, jarPath: "input/app.jar" }, runtime);
    assert.equal(result.signatureVerified, true);
    assert.equal(result.publisherIdentity, "not-assessed");
    assert.equal(result.artifactSha256, createHash("sha256").update(await readFile(join(testFixture.input, "app.jar"))).digest("hex"));
    assert.deepEqual(invocation, {
      file: "jarsigner",
      args: ["-verify", "-verbose", "-certs", join(testFixture.input, "app.jar")],
      cwd: testFixture.root,
      timeoutMs: 300_000,
    });
    assert.equal(result.outputFile, "/tmp/java-artifact.log");
  } finally { await testFixture.cleanup(); }
});

test("rejects unsigned JAR output even when jarsigner exits successfully and records workflow evidence", async () => {
  const testFixture = await fixture();
  try {
    const runtime: JavaArtifactsRuntime = { async run() { return commandResult(["jar is unsigned."], { exitCode: 0 }); } };
    const result = await verifyJarSignature({ repositoryPath: testFixture.root, jarPath: "input/app.jar" }, runtime);
    assert.equal(result.signatureVerified, false);
    const context = workflowContext();
    const step = createJarSignatureVerificationStep({ jarPath: "input/app.jar" }, runtime);
    await assert.rejects(Promise.resolve(invokeAction(step.action!, { repositoryPath: testFixture.root }, context)), /signature verification failed/u);
    assert.equal((context.metadata.get(JAVA_JAR_SIGNATURE_RESULTS) as Array<{ signatureVerified: boolean }>)[0]!.signatureVerified, false);
    assert.deepEqual(step.action!.describe().effects, ["local-execution", "read-only"]);
    assert.deepEqual(step.action!.describe().requiredTools, ["jarsigner"]);
  } finally { await testFixture.cleanup(); }
});

test("rejects out-of-repository JARs and detects changes during verification", async () => {
  const testFixture = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "metafac-java-outside-"));
  const externalJar = join(outside, "outside.jar");
  await writeFile(externalJar, "outside");
  try {
    const runtime: JavaArtifactsRuntime = { async run() {
      await writeFile(join(testFixture.input, "app.jar"), "changed");
      return commandResult(["jar verified."]);
    } };
    await assert.rejects(verifyJarSignature({ repositoryPath: testFixture.root, jarPath: externalJar }, runtime), /inside the repository/u);
    await assert.rejects(verifyJarSignature({ repositoryPath: testFixture.root, jarPath: "input/app.jar" }, runtime), /changed during signature verification/u);
  } finally {
    await testFixture.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test("maps only native installer formats and rejects non-native selection before running jpackage", async () => {
  assert.equal(jpackageInstallerTypeForPlatform("msi", "win32"), "msi");
  assert.equal(jpackageInstallerTypeForPlatform("exe", "darwin"), undefined);
  assert.equal(jpackageInstallerTypeForPlatform("pkg", "darwin"), "pkg");
  assert.equal(jpackageInstallerTypeForPlatform("deb", "linux"), "deb");
  assert.equal(jpackageInstallerTypeForPlatform("rpm", "linux"), "rpm");
  assert.equal(jpackageInstallerTypeForPlatform("msi", "linux"), undefined);
  const hostFormat = process.platform === "win32" ? "msi" : process.platform === "darwin" ? "pkg" : "deb";
  const testFixture = await fixture();
  try {
    let called = false;
    const runtime: JavaArtifactsRuntime = { async run() { called = true; return commandResult([]); } };
    const unsupportedFormat = process.platform === "win32" ? "deb" : process.platform === "darwin" ? "exe" : "pkg";
    await assert.rejects(createJpackageInstaller({ repositoryPath: testFixture.root, ...jpackageSelection(unsupportedFormat) }, runtime), /not supported on native host/u);
    assert.equal(called, false);
    assert.ok(["exe", "msi", "dmg", "pkg", "deb", "rpm"].includes(hostFormat));
  } finally { await testFixture.cleanup(); }
});

test("forwards fixed jpackage arguments, hashes its one native output, and records workflow metadata", async () => {
  const testFixture = await fixture();
  try {
    let argumentsSeen: readonly string[] = [];
    const selectedFormat = process.platform === "win32" ? "msi" : process.platform === "darwin" ? "pkg" : "deb";
    const extension = `.${selectedFormat}`;
    const runtime: JavaArtifactsRuntime = { async run(options) {
      argumentsSeen = options.args;
      const destination = options.args[options.args.indexOf("--dest") + 1]!;
      await writeFile(join(destination, `ExampleApp${extension}`), "installer");
      return commandResult(["packaging complete"]);
    } };
    const selection = jpackageSelection(selectedFormat);
    const result = await createJpackageInstaller({ repositoryPath: testFixture.root, ...selection }, runtime);
    assert.equal(result.passed, true);
    assert.equal(result.artifactSha256, createHash("sha256").update("installer").digest("hex"));
    assert.deepEqual(argumentsSeen, ["--type", selectedFormat, "--input", testFixture.input, "--dest", join(testFixture.root, "installer-output"), "--name", "ExampleApp", "--app-version", "1.2.3", "--main-jar", "app.jar", "--main-class", "com.example.Main"]);
    assert.equal(argumentsSeen.some((argument) => /sign|credential|password/i.test(argument)), false);
    const context = workflowContext();
    const workflowSelection = jpackageSelection(selectedFormat, "workflow-installer");
    const step = createJpackageInstallerStep(workflowSelection, runtime);
    await invokeAction(step.action!, { repositoryPath: testFixture.root }, context);
    assert.equal((context.metadata.get(JPACKAGE_INSTALLER_RESULTS) as Array<{ passed: boolean }>)[0]!.passed, true);
    assert.deepEqual(step.action!.describe().effects, ["local-execution", "local-write"]);
    assert.deepEqual(step.action!.describe().requiredTools, ["jpackage"]);
  } finally { await testFixture.cleanup(); }
});

test("preserves partial output on failed packaging and rejects collisions or unsafe paths", async () => {
  const testFixture = await fixture();
  try {
    const selectedFormat = process.platform === "win32" ? "msi" : process.platform === "darwin" ? "pkg" : "deb";
    const runtime: JavaArtifactsRuntime = { async run(options) {
      const destination = options.args[options.args.indexOf("--dest") + 1]!;
      await writeFile(join(destination, "partial.log"), "partial");
      return commandResult(["failed"], { exitCode: 1 });
    } };
    const selection = jpackageSelection(selectedFormat, "partial-output");
    const result = await createJpackageInstaller({ repositoryPath: testFixture.root, ...selection }, runtime);
    assert.equal(result.passed, false);
    assert.equal(result.partialOutputDirectory, join(testFixture.root, "partial-output"));
    assert.deepEqual(await readdir(result.partialOutputDirectory!), ["partial.log"]);
    await assert.rejects(createJpackageInstaller({ repositoryPath: testFixture.root, ...selection }, runtime), /already exists/u);
    await assert.rejects(createJpackageInstaller({ repositoryPath: testFixture.root, ...jpackageSelection(selectedFormat, "../outside") }, runtime), /inside the repository/u);
    await writeFile(join(testFixture.root, "escape.jar"), "outside input");
    await assert.rejects(createJpackageInstaller({ repositoryPath: testFixture.root, ...jpackageSelection(selectedFormat), mainJar: "../escape.jar" }, runtime), /input directory/u);
    await assert.rejects(
      createJpackageInstaller({ repositoryPath: testFixture.root, ...jpackageSelection(selectedFormat, "input/installer") }, runtime),
      /must not be inside its input directory/u,
    );
    assert.deepEqual(await readdir(testFixture.input), ["app.jar"]);
    const changedSourceRuntime: JavaArtifactsRuntime = { async run(options) {
      await writeFile(join(testFixture.input, "app.jar"), "changed during packaging");
      const destination = options.args[options.args.indexOf("--dest") + 1]!;
      await writeFile(join(destination, `ExampleApp.${selectedFormat}`), "installer");
      return commandResult(["packaging complete"]);
    } };
    const changedSource = await createJpackageInstaller({
      repositoryPath: testFixture.root,
      ...jpackageSelection(selectedFormat, "changed-source-output"),
    }, changedSourceRuntime);
    assert.equal(changedSource.passed, false);
    assert.match(changedSource.summary, /input changed during packaging/u);
    assert.equal(changedSource.partialOutputDirectory, join(testFixture.root, "changed-source-output"));
    const failedWorkflowContext = workflowContext();
    const failedStep = createJpackageInstallerStep(jpackageSelection(selectedFormat, "workflow-failure"), runtime);
    await assert.rejects(
      Promise.resolve(invokeAction(failedStep.action!, { repositoryPath: testFixture.root }, failedWorkflowContext)),
      /Jpackage installer creation failed/u,
    );
    assert.equal((failedWorkflowContext.metadata.get(JPACKAGE_INSTALLER_RESULTS) as Array<{ passed: boolean }>)[0]!.passed, false);
  } finally { await testFixture.cleanup(); }
});
