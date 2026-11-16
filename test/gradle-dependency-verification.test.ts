import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { runGradleDependencyVerification } from "../src/integrations/gradle-dependency-verification.js";
import type { CommandOutput, CommandOutputOptions } from "../src/integrations/command-output.js";

const root = await mkdtemp(join(tmpdir(), "factory-gradle-verification-"));
after(() => rm(root, { recursive: true, force: true }));
const metadataPath = join(root, "gradle", "verification-metadata.xml");
const checksum = "0123456789abcdef".repeat(4);
const metadata = `<verification-metadata><configuration><verify-metadata>true</verify-metadata><verify-signatures>false</verify-signatures></configuration><components><component group="org.example" name="library" version="1.0"><artifact name="library-1.0.jar"><sha256 value="${checksum}" /></artifact></component></components></verification-metadata>`;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const success: CommandOutput = { exitCode: 0, outputFile: "/tmp/gradle.log", lineCount: 1, tail: [] };

async function prepareProject(): Promise<void> {
  await mkdir(join(root, "gradle"), { recursive: true });
  await rm(metadataPath, { force: true });
  await writeFile(metadataPath, metadata);
  await writeFile(join(root, process.platform === "win32" ? "gradlew.bat" : "gradlew"), "wrapper stub");
}

test("strict Gradle verification runs only with an exact reviewed metadata digest", async () => {
  await prepareProject();
  const calls: CommandOutputOptions[] = [];
  const result = await runGradleDependencyVerification({
    projectPath: root,
    task: "check",
    reviewedMetadataSha256: sha256(metadata),
  }, { run: async (options) => { calls.push(options); return success; } });
  assert.equal(result.passed, true);
  assert.equal(result.task, "check");
  assert.equal(result.metadataSha256, sha256(metadata));
  assert.equal(result.outputFile, success.outputFile);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.cwd, root);
  assert.equal(calls[0]?.printTail, false);
  assert.ok(calls[0]?.args.includes("--dependency-verification=strict"));
  assert.ok(!calls[0]?.args.some((argument) => argument.startsWith("--write-verification-metadata")));
  if (process.platform === "win32") {
    assert.equal(calls[0]?.file, process.env.ComSpec ?? "cmd.exe");
    assert.deepEqual(calls[0]?.args, ["/d", "/s", "/c", '"gradlew.bat --dependency-verification=strict check"']);
  } else {
    assert.equal(calls[0]?.file, "./gradlew");
    assert.deepEqual(calls[0]?.args, ["--dependency-verification=strict", "check"]);
  }
});

test("missing, unreviewed, and symlinked verification metadata fail before Gradle runs", async () => {
  await prepareProject();
  let calls = 0;
  const runtime = { run: async () => { calls++; return success; } };
  await rm(metadataPath);
  const missing = await runGradleDependencyVerification({ projectPath: root, task: "check", reviewedMetadataSha256: sha256(metadata) }, runtime);
  assert.equal(missing.error?.code, "metadata-missing");
  assert.equal(calls, 0);

  await writeFile(metadataPath, metadata);
  const mismatch = await runGradleDependencyVerification({ projectPath: root, task: "check", reviewedMetadataSha256: "0".repeat(64) }, runtime);
  assert.equal(mismatch.error?.code, "metadata-review-mismatch");
  assert.equal(mismatch.metadataSha256, sha256(metadata));
  assert.equal(calls, 0);

  const outside = join(root, "outside-verification.xml");
  await writeFile(outside, metadata);
  await rm(metadataPath);
  await symlink(outside, metadataPath);
  const linked = await runGradleDependencyVerification({ projectPath: root, task: "check", reviewedMetadataSha256: sha256(metadata) }, runtime);
  assert.equal(linked.error?.code, "metadata-invalid");
  assert.equal(calls, 0);
});

test("Gradle metadata changes during a command invalidate its result", async () => {
  await prepareProject();
  const changedMetadata = metadata.replace("1.0", "1.1");
  const result = await runGradleDependencyVerification({
    projectPath: root,
    task: "check",
    reviewedMetadataSha256: sha256(metadata),
  }, { run: async () => {
    await writeFile(metadataPath, changedMetadata);
    return success;
  } });
  assert.equal(result.passed, false);
  assert.equal(result.error?.code, "metadata-changed-during-verification");
});

test("Gradle command failures expose structured verification, metadata, timeout, and launch errors", async () => {
  await prepareProject();
  const options = { projectPath: root, task: "check", reviewedMetadataSha256: sha256(metadata) };
  const runWith = (result: CommandOutput) =>
    runGradleDependencyVerification(options, { run: async () => result });

  const verification = await runWith({ ...success, exitCode: 1, tail: ["Dependency verification failed for configuration ':classpath'"] });
  assert.equal(verification.error?.code, "dependency-verification-failed");
  assert.equal(verification.error?.exitCode, 1);

  const invalidMetadata = await runWith({ ...success, exitCode: 1, tail: ["Could not parse verification metadata file"] });
  assert.equal(invalidMetadata.error?.code, "metadata-invalid");

  const timedOut = await runWith({ ...success, exitCode: 1, timedOut: true });
  assert.equal(timedOut.error?.code, "gradle-timeout");

  const missingGradle = await runWith({ ...success, exitCode: 1, launchErrorCode: "ENOENT" });
  assert.equal(missingGradle.error?.code, "gradle-not-installed");

  const launchFailed = await runWith({ ...success, exitCode: 1, launchErrorCode: "EACCES" });
  assert.equal(launchFailed.error?.code, "gradle-launch-failed");

  const taskFailed = await runWith({ ...success, exitCode: 2, tail: ["Task ':check' failed"] });
  assert.equal(taskFailed.error?.code, "gradle-task-failed");
});

test("Gradle task, digest, and timeout inputs are constrained", async () => {
  await prepareProject();
  const runtime = { run: async () => success };
  const options = { projectPath: root, task: "check", reviewedMetadataSha256: sha256(metadata) };
  await assert.rejects(runGradleDependencyVerification({ ...options, task: "check; touch /tmp/pwned" }, runtime), /without command-line flags/);
  await assert.rejects(runGradleDependencyVerification({ ...options, reviewedMetadataSha256: "not-a-digest" }, runtime), /reviewed verification metadata SHA-256/);
  await assert.rejects(runGradleDependencyVerification({ ...options, timeoutMs: 300_001 }, runtime), /timeout must be between/);
});
