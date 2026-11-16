import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runWorkflow } from "../src/workflow/runner.js";
import { createDevelopmentCheckWorkflow } from "../.metafac/scripts/development-check.js";

async function runWithTemporaryHistory<T>(run: () => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "metafac-development-check-"));
  const previousDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
  process.env.SOFTWARE_FACTORY_RUNS_DIR = directory;
  try {
    return await run();
  } finally {
    if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
    else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  }
}

function output(exitCode: number) {
  return { exitCode, outputFile: "/tmp/development-check.log", lineCount: 1, tail: [] };
}

test("development check runs pnpm tests before lint and omits build", async () => {
  const commands: string[] = [];
  const workflow = createDevelopmentCheckWorkflow({
    run: async ({ args }) => {
      commands.push(args[1] ?? "");
      return output(0);
    },
  });

  await runWithTemporaryHistory(() => runWorkflow(workflow, { projectPath: process.cwd() }, { output: "silent" }));
  assert.deepEqual(commands, ["test", "lint"]);
  assert.equal(workflow.steps.length, 2);
});

test("development check skips lint when tests fail", async () => {
  const commands: string[] = [];
  const workflow = createDevelopmentCheckWorkflow({
    run: async ({ args }) => {
      commands.push(args[1] ?? "");
      return output(1);
    },
  });

  await assert.rejects(runWithTemporaryHistory(() => runWorkflow(workflow, { projectPath: process.cwd() }, { output: "silent" })), /pnpm test failed/);
  assert.deepEqual(commands, ["test"]);
});
