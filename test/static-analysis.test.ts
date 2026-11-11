import assert from "node:assert/strict";
import { dirname } from "node:path";
import { readFile, rm } from "node:fs/promises";
import { test } from "node:test";
import { createTechnologyStaticAnalysisExamples, staticAnalysisTechnologies } from "../examples/static-analysis-technology-examples.js";
import { runStaticAnalysis } from "../src/integrations/static-analysis.js";
import type { Workflow } from "../src/workflow/types.js";
import { runWorkflow } from "../src/workflow/runner.js";

const root = process.cwd();

test("technology examples run explicit static-analysis commands and record passing results", async () => {
  const calls: [string, string[], string, number][] = [];
  const steps = createTechnologyStaticAnalysisExamples({ run: async (file, args, cwd, timeout) => {
    calls.push([file, args, cwd, timeout]);
    return { exitCode: 0 };
  } });
  assert.deepEqual(Object.keys(steps), [...staticAnalysisTechnologies]);
  for (const technology of staticAnalysisTechnologies) {
    const step = steps[technology];
    const workflow: Workflow<{ repositoryPath: string }> = {
      name: `${technology} static analysis`, description: "Test configured analyzer step.", startStep: step.name, steps: [step],
    };
    const result = await runWorkflow(workflow, { repositoryPath: root });
    assert.equal(result.status, "succeeded", technology);
    assert.equal(result.steps[0]?.status, "succeeded", technology);
    assert.equal((result.metadata.get("staticAnalysisResult") as { passed: boolean }).passed, true, technology);
  }
  assert.equal(calls.length, staticAnalysisTechnologies.length);
  assert.ok(calls.every(([file, args, cwd, timeout]) => file && args.length && cwd === root && timeout === 120_000));
});

test("static-analysis failures fail the step and missing tools do not pass", async () => {
  const failed = createTechnologyStaticAnalysisExamples({ run: async () => ({ exitCode: 2, stderr: "finding found" }) })["pnpm"];
  const workflow: Workflow<{ repositoryPath: string }> = { name: "Failing analysis", description: "Test failure handling.", startStep: failed.name, steps: [failed] };
  await assert.rejects(runWorkflow(workflow, { repositoryPath: root }), /ESLint failed \(exit 2\)/);
  await assert.rejects(runStaticAnalysis(root, { name: "ESLint", file: "missing-tool", args: [] }, { run: async () => { throw new Error("missing-tool is not installed"); } }), /not installed/);
  await assert.rejects(runStaticAnalysis(root, { name: "ESLint", file: "eslint", args: [""] }, { run: async () => ({ exitCode: 0 }) }), /arguments/);
});

test("default analyzer runner retains complete output on success and failure", async () => {
  const success = await runStaticAnalysis(root, {
    name: "Node",
    file: process.execPath,
    args: ["-e", "console.log('success detail')"],
  });
  assert.equal(success.passed, true);
  assert.equal(success.lineCount, 1);
  assert.ok(success.outputFile);
  assert.match(success.summary, new RegExp(success.outputFile));
  assert.equal(await readFile(success.outputFile, "utf8"), "success detail\n");

  const failure = await runStaticAnalysis(root, {
    name: "Node",
    file: process.execPath,
    args: ["-e", "console.error('failure detail'); process.exitCode = 3"],
  });
  assert.equal(failure.passed, false);
  assert.equal(failure.exitCode, 3);
  assert.ok(failure.outputFile);
  assert.match(failure.summary, /failure detail/);
  assert.match(failure.summary, new RegExp(failure.outputFile));
  assert.equal(await readFile(failure.outputFile, "utf8"), "failure detail\n");

  await Promise.all([success.outputFile, failure.outputFile].map((outputFile) => rm(dirname(outputFile), { recursive: true, force: true })));
});
