import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkProjectValidations, runProjectValidations } from "../src/integrations/project-validation.js";
import { createProjectValidationAction } from "../src/workflow/actions/project-validation.js";
import { checkProjectValidationRetryLimit, projectValidationsPassed, projectValidationRetryLimit } from "../src/workflow/checks/project-validation.js";
import { createProjectValidationStep } from "../src/workflow/steps/code/project-validation.js";
import { PROJECT_VALIDATION_EVIDENCE, PROJECT_VALIDATION_FEEDBACK, PROJECT_VALIDATION_RETRIES, PROJECT_VALIDATION_RESULTS } from "../src/workflow/metadata.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";

const execFileAsync = promisify(execFile);
const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const testRunsDirectory = await mkdtemp(join(tmpdir(), "factory-validation-runs-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = testRunsDirectory;
after(async () => {
  if (previousRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
  else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
  await rm(testRunsDirectory, { recursive: true, force: true });
});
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
    assert.equal(checkProjectValidations(undefined), "Project validation did not produce results.");
    assert.match(String(checkProjectValidations({ sourceFingerprint: "snapshot", sourceStable: true, lint: [{ tool: "eslint", exitCode: 1, passed: false, summary: "eslint failed" }] })), /eslint failed/);
    assert.equal(checkProjectValidationRetryLimit(0), true);
    assert.match(String(checkProjectValidationRetryLimit(5)), /five times/);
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

test("validation attempts persist bounded, redacted evidence without arbitrary metadata", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}\n");
    const ctx = context();
    ctx.id = "validation-evidence-test";
    ctx.metadata.set("privateValue", "do-not-persist");
    let calls = 0;
    const action = createProjectValidationAction({
      compiler: { run: async () => ++calls === 1
        ? { exitCode: 1, stderr: `${"diagnostic ".repeat(200)}\nAPI_TOKEN=super-secret-token\nBearer super-secret-bearer` }
        : { exitCode: 0 } },
    });
    await action.execute({ repositoryPath: root, context: ctx });
    await action.execute({ repositoryPath: root, context: ctx });
    const evidence = ctx.metadata.get(PROJECT_VALIDATION_EVIDENCE) as { attempt: number; sourceFingerprint: string; sourceStable: boolean; checks: { tool: string; passed: boolean; summary: string }[] }[];
    assert.deepEqual(evidence.map(({ attempt }) => attempt), [1, 2]);
    assert.equal(evidence[0]?.checks[0]?.tool, "tsc");
    assert.equal(evidence[0]?.checks[0]?.passed, false);
    assert.equal(evidence[1]?.checks[0]?.passed, true);
    assert.ok(evidence[0]?.sourceFingerprint);
    assert.equal(evidence[0]?.sourceStable, true);
    assert.ok(evidence[0]!.checks[0]!.summary.length <= 500);
    assert.match(evidence[0]!.checks[0]!.summary, /API_TOKEN=\[REDACTED\]/);
    assert.match(evidence[0]!.checks[0]!.summary, /Bearer \[REDACTED\]/);
    const stored = JSON.parse(await readFile(join(testRunsDirectory, `${ctx.id}.json`), "utf8"));
    assert.deepEqual(stored.metadata.projectValidationEvidence, evidence);
    assert.equal("projectValidationResults" in stored.metadata, false);
    assert.equal("privateValue" in stored.metadata, false);
    assert.ok(!JSON.stringify(stored).includes("super-secret-token"));
    assert.ok(!JSON.stringify(stored).includes("do-not-persist"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("configured security findings gate validation and persist source-bound evidence", async () => {
  const root = await project();
  try {
    await writeFile(join(root, ".software-factory.json"), JSON.stringify({ securityScan: { provider: "osv-scanner", policy: "blocking" } }));
    const ctx = context();
    ctx.id = "security-validation-test";
    const result = await createProjectValidationAction({ security: { run: async () => ({
      exitCode: 1,
      stdout: JSON.stringify({ results: [{ packages: [{ vulnerabilities: [{ id: "GHSA-test" }], groups: [{ ids: ["GHSA-test"] }] }] }] }),
    }) } }).execute({ repositoryPath: root, context: ctx });
    assert.equal(result, undefined);
    assert.match(String(ctx.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /osv-scanner found 1 vulnerability group/);
    const stored = JSON.parse(await readFile(join(testRunsDirectory, `${ctx.id}.json`), "utf8"));
    const check = stored.metadata.projectValidationEvidence[0].checks[0];
    assert.equal(check.tool, "osv-scanner");
    assert.equal(check.passed, false);
    assert.match(check.summary, /blocking policy/);
    assert.ok(stored.metadata.projectValidationEvidence[0].sourceFingerprint);
    assert.equal(stored.metadata.projectValidationEvidence[0].sourceStable, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("configured container checks gate validation and persist bounded evidence", async () => {
  const root = await project();
  try {
    await writeFile(join(root, ".software-factory.json"), JSON.stringify({ containerCheck: { provider: "docker", image: "node:22", command: ["npm", "test"] } }));
    const ctx = context();
    ctx.id = "container-validation-test";
    await createProjectValidationAction({ container: { run: async () => ({ exitCode: 1, stderr: "test failed" }) } }).execute({ repositoryPath: root, context: ctx });
    assert.match(String(ctx.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /docker container check failed/);
    const stored = JSON.parse(await readFile(join(testRunsDirectory, `${ctx.id}.json`), "utf8"));
    const check = stored.metadata.projectValidationEvidence[0].checks[0];
    assert.equal(check.tool, "docker");
    assert.equal(check.passed, false);
    assert.match(check.summary, /test failed/);
    assert.ok(stored.metadata.projectValidationEvidence[0].sourceFingerprint);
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
