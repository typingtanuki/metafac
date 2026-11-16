import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { createMavenCommand, runMavenCommand, type MavenOperation } from "../src/integrations/maven-commands.js";
import { createMavenSteps, MAVEN_COMMAND_RESULTS } from "../src/workflow/steps/code/maven.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "metafac-maven-"));
  await writeFile(join(root, "pom.xml"), "<project/>");
  return root;
}

function context(): WorkflowContext {
  return { id: "maven-run", workflowName: "Maven lifecycle", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

const lifecycle: readonly [MavenOperation, string][] = [
  ["build", "compile"],
  ["test", "test"],
  ["verify", "verify"],
  ["package", "package"],
];

test("uses Maven Wrapper when present and maps each explicit operation to its lifecycle goal", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "mvnw"), "wrapper");
    await writeFile(join(root, "mvnw.cmd"), "wrapper");
    for (const [operation, goal] of lifecycle) {
      const result = await runMavenCommand({ projectPath: root, operation }, {
        async run(file, args, cwd, timeoutMs) {
          assert.equal(cwd, root);
          assert.equal(timeoutMs, 300_000);
          if (process.platform === "win32") {
            assert.equal(file, process.env.ComSpec ?? "cmd.exe");
            assert.deepEqual(args, ["/d", "/s", "/c", `"mvnw.cmd --batch-mode ${goal}"`]);
          } else {
            assert.equal(file, "./mvnw");
            assert.deepEqual(args, ["--batch-mode", goal]);
          }
          return { exitCode: 0, outputFile: "/tmp/maven.log", lineCount: 3 };
        },
      });
      assert.equal(result.operation, operation);
      assert.equal(result.goal, goal);
      assert.equal(result.passed, true);
      assert.equal(result.outputFile, "/tmp/maven.log");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("falls back to system Maven and returns bounded failure details", async () => {
  const root = await project();
  try {
    const command = await createMavenCommand("test", root);
    if (process.platform === "win32") {
      assert.equal(command.file, process.env.ComSpec ?? "cmd.exe");
      assert.deepEqual(command.args, ["/d", "/s", "/c", '"mvn.cmd --batch-mode test"']);
    } else {
      assert.deepEqual(command, { file: "mvn", args: ["--batch-mode", "test"], goal: "test" });
    }
    const failed = await runMavenCommand({ projectPath: root, operation: "verify" }, {
      async run() { return { exitCode: 1, stderr: "BUILD FAILURE: test assertion" }; },
    });
    assert.equal(failed.passed, false);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.summary, /BUILD FAILURE: test assertion/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects invalid operation and timeout before invoking Maven and fails on timeout", async () => {
  const root = await project();
  try {
    let calls = 0;
    const runtime = { async run() { calls++; return { exitCode: 124, timedOut: true }; } };
    await assert.rejects(runMavenCommand({ projectPath: root, operation: "deploy" as never }, runtime), /operation must be/u);
    await assert.rejects(runMavenCommand({ projectPath: root, operation: "test", timeoutMs: 301_000 }, runtime), /timeout must be/u);
    assert.equal(calls, 0);
    await assert.rejects(runMavenCommand({ projectPath: root, operation: "test", timeoutMs: 1_000 }, runtime), /timed out/u);
    assert.equal(calls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Maven workflow steps retain each operation result and fail on Maven errors", async () => {
  const root = await project();
  try {
    const workflowContext = context();
    const calls: string[] = [];
    const steps = createMavenSteps({ async run(_file, args) {
      const text = args.join(" ");
      calls.push(lifecycle.find(([, goal]) => text.includes(goal))![1]);
      return { exitCode: 0 };
    } });
    for (const step of steps) await invokeAction(step.action!, { repositoryPath: root }, workflowContext);
    assert.deepEqual(calls, lifecycle.map(([, goal]) => goal));
    const results = workflowContext.metadata.get(MAVEN_COMMAND_RESULTS) as { operation: string; passed: boolean }[];
    assert.deepEqual(results.map(({ operation, passed }) => [operation, passed]), lifecycle.map(([operation]) => [operation, true]));

    const failedStep = createMavenSteps({ async run() { return { exitCode: 2, stderr: "verification failed" }; } })[2]!;
    await assert.rejects(async () => invokeAction(failedStep.action!, { repositoryPath: root }, context()), /Maven verify failed/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
