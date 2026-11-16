import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createArtifactUatWorkflow } from "../.metafac/scripts/artifact-uat-sample.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";
import { TECHNOLOGY_COMMAND_EVIDENCE } from "../src/workflow/metadata.js";
import { runWorkflow } from "../src/workflow/runner.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-uat-sample-"));
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "init"], { cwd: root });
  await writeFile(join(root, ".gitignore"), "build.apk\n");
  return root;
}


test("artifact UAT builds once, tests the copied output, and records its digest", async () => {
  const root = await fixture();
  try {
    let tested = "";
    const workflow = createArtifactUatWorkflow("assembleDebug", "8.10", { run: async (_file, _args, cwd) => {
      await writeFile(join(cwd, "build.apk"), "apk-bytes");
      return { exitCode: 0 };
    } }, { run: async (_provider, args, cwd) => {
      assert.ok(args.some((argument) => argument.includes(`source=${cwd},target=/workspace`)));
      tested = await readFile(join(cwd, "artifact"), "utf8");
      return { exitCode: 0 };
    } });
    const result = await runWorkflow(workflow, { repositoryPath: root, artifactPath: "build.apk", image: "trusted/test:1", command: ["test", "-f", "/workspace/artifact"], provider: "docker" }, { output: "silent" });
    assert.equal(tested, "apk-bytes");
    const recorded = result.metadata.get("artifactUat");
    assert.ok(recorded && typeof recorded === "object" && "passed" in recorded && "artifactSha256" in recorded);
    assert.equal(recorded.passed, true);
    assert.match(String(recorded.artifactSha256), /^[a-f0-9]{64}$/u);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("artifact UAT rejects missing build evidence and failed acceptance", async () => {
  const root = await fixture();
  try {
    const workflow = createArtifactUatWorkflow("assembleDebug", "8.10", {}, { run: async () => ({ exitCode: 1, stderr: "acceptance failed" }) });
    await writeFile(join(root, "build.apk"), "apk-bytes");
    const context = {
      id: "uat-run", workflowName: "artifact uat", startedAt: new Date().toISOString(),
      status: "running" as const, steps: [], metadata: new Map<string, unknown>([[TECHNOLOGY_COMMAND_EVIDENCE, []]]),
    };
    await assert.rejects(Promise.resolve(invokeAction(workflow.steps[1]!.action!, { repositoryPath: root, artifactPath: "build.apk", image: "trusted/test:1", command: ["test"], provider: "docker" }, context)), /Successful build evidence is required/);
    const fingerprint = await workingTreeFingerprint(root);
    context.metadata.set(TECHNOLOGY_COMMAND_EVIDENCE, [{ name: "Gradle assemble", file: "./gradlew", args: ["assembleDebug"], exitCode: 0, sourceFingerprint: fingerprint }]);
    await assert.rejects(Promise.resolve(invokeAction(workflow.steps[1]!.action!, { repositoryPath: root, artifactPath: "build.apk", image: "trusted/test:1", command: ["test"], provider: "docker" }, context)), /Artifact acceptance failed/);
    const recorded = context.metadata.get("artifactUat");
    assert.ok(recorded && typeof recorded === "object" && "passed" in recorded);
    assert.equal(recorded.passed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

