import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createProjectValidationAction, createProjectValidationStep, projectValidationsPassed, projectValidationRetryLimit, runProjectValidations } from "../src/integrations/project-validation.js";
import { PROJECT_VALIDATION_FEEDBACK, PROJECT_VALIDATION_RETRIES, PROJECT_VALIDATION_RESULTS } from "../src/workflow/metadata.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";

const execFileAsync = promisify(execFile);
async function project() {
  const root = await mkdtemp(join(tmpdir(), "factory-validation-"));
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd: root });
  await execFileAsync("git", ["config", "user.email", "factory@example.test"], { cwd: root });
  await writeFile(join(root, "baseline.txt"), "baseline\n");
  await execFileAsync("git", ["add", "baseline.txt"], { cwd: root });
  await execFileAsync("git", ["commit", "-qm", "chore: initialize"], { cwd: root });
  return root;
}
function context(): WorkflowContext { return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() }; }

test("project validation runs each detected adapter and normalizes failures", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}");
    await writeFile(join(root, "eslint.config.js"), "export default [];\n");
    await writeFile(join(root, "biome.json"), "{}\n");
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --import tsx --test" } }));
    const linterCalls: string[] = [];
    const results = await runProjectValidations(root, {
      compiler: { run: async () => ({ exitCode: 0 }) },
      linter: { run: async (_file, args) => { linterCalls.push(args.join(" ")); return { exitCode: args.includes("eslint") ? 0 : 1 }; } },
      tests: { run: async () => ({ exitCode: 0 }) },
    });
    assert.equal(results.compile?.passed, true);
    assert.deepEqual(results.lint?.map(({ passed }) => passed), [true, false]);
    assert.equal(linterCalls.length, 2);
    assert.equal(results.tests?.passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("no configured tool is a clean skip and the pure check rejects a failed result", async () => {
  const root = await project();
  try {
    const emptyResults = await runProjectValidations(root);
    assert.deepEqual(Object.keys(emptyResults), ["sourceFingerprint", "sourceStable"]);
    assert.equal(emptyResults.sourceStable, true);
    assert.equal(projectValidationsPassed({ context: { metadata: new Map([[PROJECT_VALIDATION_RESULTS, { sourceFingerprint: "snapshot", sourceStable: true }]]) } }), true);
    assert.match(String(projectValidationsPassed({ context: { metadata: new Map([[PROJECT_VALIDATION_RESULTS, { sourceFingerprint: "snapshot", sourceStable: true, lint: [{ passed: false, summary: "eslint failed" }, { passed: true, summary: "prettier passed" }] }]]) } })), /eslint failed/);
    assert.match(String(projectValidationRetryLimit({ context: { metadata: new Map([[PROJECT_VALIDATION_RETRIES, 5]]) } })), /five times/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed project validation routes back to development, includes failure feedback, and can proceed after it passes", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}");
    let builds = 0;
    const workflow: Workflow<{ repositoryPath: string }> = {
      name: "Validation retry", description: "Checks fail before proceeding and retry after development.", startStep: "Validate project",
      initialMetadata: new Map([[PROJECT_VALIDATION_RETRIES, 0]]),
      steps: [
        createProjectValidationStep({ compiler: { run: async () => ({ exitCode: ++builds === 1 ? 2 : 0, stderr: builds === 1 ? "src/app.ts(1): missing type" : "" }) } }),
        { name: "Develop feature", description: "Receives validation feedback.", action: { name: "develop", description: "records feedback", execute: ({ context }) => { assert.match(String(context.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /tsc build failed/);
        assert.match(String(context.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /src\/app\.ts\(1\): missing type/); } }, next: "Validate project" },
        { name: "Commit feature", description: "Reached only after validation passes.", action: { name: "commit", description: "records commit", execute: () => { assert.equal(builds, 2); } } },
      ],
    };
    const result = await runWorkflow(workflow, { repositoryPath: root });
    assert.equal(result.status, "succeeded");
    assert.equal(builds, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("source changes while checks run are reported as failed validation", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}\n");
    const results = await runProjectValidations(root, {
      compiler: { run: async () => { await writeFile(join(root, "changed.ts"), "export {};\n"); return { exitCode: 0 }; } },
    });
    assert.equal(results.sourceStable, false);
    assert.match(String(projectValidationsPassed({ context: { metadata: new Map([[PROJECT_VALIDATION_RESULTS, results]]) } })), /changed while project checks ran/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("validation action checkpoints aggregate failure feedback and increments bounded retry state", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}");
    const ctx = context();
    await createProjectValidationAction({ compiler: { run: async () => ({ exitCode: 1 }) } }).execute({ repositoryPath: root, context: ctx });
    assert.equal(ctx.metadata.get(PROJECT_VALIDATION_RETRIES), 1);
    assert.match(String(ctx.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /tsc build failed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
