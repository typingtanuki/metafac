import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkProjectValidations, runProjectValidations, type ProjectValidationPolicy, type ProjectValidationResults } from "../src/integrations/project-validation.js";
import { createMcpToolAdapter } from "../src/integrations/mcp-adapter.js";
import { createProjectValidationAction, type ProjectValidationEvidence } from "../src/workflow/actions/project-validation.js";
import { checkProjectValidationRetryLimit, projectValidationsPassedCheck, projectValidationRetryLimitCheck } from "../src/workflow/checks/project-validation.js";
import { createProjectValidationStep } from "../src/workflow/steps/code/project-validation.js";
import { PROJECT_VALIDATION_EVIDENCE, PROJECT_VALIDATION_FEEDBACK, PROJECT_VALIDATION_RETRIES, PROJECT_VALIDATION_RESULTS, VALIDATED_SOURCE } from "../src/workflow/metadata.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";
import { createTestAction, invokeAction, invokeCheck } from "./workflow-contract-helpers.js";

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

test("MCP project validation preserves no-checks and scoped check evidence", async () => {
  const emptyRoot = await project();
  const checkedRoot = await project();
  try {
    await writeFile(join(checkedRoot, "tsconfig.json"), "{}");
    await writeFile(join(checkedRoot, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    const adapter = createMcpToolAdapter({
      availableTools: ["runProjectValidations"],
      async authorize() { return true; },
      async execute(_name, arguments_) {
        const input = arguments_ as { repositoryPath: string; policy?: ProjectValidationPolicy };
        return runProjectValidations(input.repositoryPath, {
          compiler: { run: async () => ({ exitCode: 0 }) },
          tests: { run: async () => ({ exitCode: 0 }) },
        }, input.policy);
      },
    });

    const noChecksResponse = await adapter.callTool({
      name: "runProjectValidations",
      arguments: { repositoryPath: emptyRoot, policy: { requiredChecks: ["compile"], minimumChecks: 1 } },
    });
    assert.equal(noChecksResponse.isError, undefined);
    const noChecks = JSON.parse(noChecksResponse.content[0]!.text) as ProjectValidationResults;
    assert.equal(noChecks.outcome, "no-checks");
    assert.deepEqual(noChecks.checksRun, []);
    assert.deepEqual(noChecks.policy, { requiredChecks: ["compile"], minimumChecks: 1 });
    assert.match(String(checkProjectValidations(noChecks)), /No project validation checks were executed/);

    const checkedResponse = await adapter.callTool({
      name: "runProjectValidations",
      arguments: { repositoryPath: checkedRoot, policy: { requiredChecks: ["compile", "tests"], minimumChecks: 2 } },
    });
    assert.equal(checkedResponse.isError, undefined);
    const checked = JSON.parse(checkedResponse.content[0]!.text) as ProjectValidationResults;
    assert.equal(checked.outcome, "checks-run");
    assert.deepEqual(checked.checksRun, ["compile", "tests"]);
    assert.deepEqual(checked.policy, { requiredChecks: ["compile", "tests"], minimumChecks: 2 });
    assert.equal(checked.tests?.scope, "unit");
    assert.equal(checkProjectValidations(checked), true);
  } finally {
    await rm(emptyRoot, { recursive: true, force: true });
    await rm(checkedRoot, { recursive: true, force: true });
  }
});

test("no configured checks are an explicit failure and verification policies require the selected coverage", async () => {
  const root = await project();
  try {
    const emptyResults = await runProjectValidations(root);
    assert.equal(emptyResults.outcome, "no-checks");
    assert.deepEqual(emptyResults.checksRun, []);
    assert.equal(emptyResults.sourceStable, true);
    assert.match(String(checkProjectValidations(emptyResults)), /No project validation checks were executed/);
    const emptyValidationContext = context();
    emptyValidationContext.metadata.set(PROJECT_VALIDATION_RESULTS, emptyResults);
    assert.match(String(invokeCheck(projectValidationsPassedCheck, { repositoryPath: root }, emptyValidationContext)), /No project validation checks were executed/);
    const noCheckContext = context();
    noCheckContext.id = "no-checks-validation-test";
    noCheckContext.metadata.set(VALIDATED_SOURCE, "old-validation");
    await invokeAction(createProjectValidationAction(), { repositoryPath: root }, noCheckContext);
    assert.match(String(noCheckContext.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /No project validation checks were executed/);
    assert.equal(noCheckContext.metadata.has(VALIDATED_SOURCE), false);
    const noCheckEvidence = noCheckContext.metadata.get(PROJECT_VALIDATION_EVIDENCE) as { outcome: string; checksRun: string[]; policy: { requiredChecks: string[] } }[];
    assert.equal(noCheckEvidence[0]?.outcome, "no-checks");
    assert.deepEqual(noCheckEvidence[0]?.checksRun, []);
    assert.deepEqual(noCheckEvidence[0]?.policy.requiredChecks, []);

    const requiredButUnavailable = await runProjectValidations(root, {}, { requiredChecks: ["tests"], minimumChecks: 2 });
    assert.match(String(checkProjectValidations(requiredButUnavailable)), /Required project checks did not run: tests/);
    assert.match(String(checkProjectValidations(requiredButUnavailable)), /at least 2 checks; 0 ran/);

    await writeFile(join(root, "tsconfig.json"), "{}");
    const checkedResults = await runProjectValidations(root, { compiler: { run: async () => ({ exitCode: 0 }) } }, { requiredChecks: ["compile"], minimumChecks: 1 });
    assert.equal(checkedResults.outcome, "checks-run");
    assert.deepEqual(checkedResults.checksRun, ["compile"]);
    assert.equal(checkProjectValidations(checkedResults), true);

    const lintFailureContext = context();
    lintFailureContext.metadata.set(PROJECT_VALIDATION_RESULTS, { ...checkedResults, checksRun: ["compile", "lint"], lint: [{ tool: "eslint", exitCode: 1, passed: false, summary: "eslint failed" }, { tool: "prettier", exitCode: 0, passed: true, summary: "prettier passed" }] });
    assert.match(String(invokeCheck(projectValidationsPassedCheck, { repositoryPath: root }, lintFailureContext)), /eslint failed/);
    const unstableContext = context();
    unstableContext.metadata.set(PROJECT_VALIDATION_RESULTS, { ...checkedResults, sourceStable: false });
    assert.match(String(invokeCheck(projectValidationsPassedCheck, { repositoryPath: root }, unstableContext)), /changed while project checks ran/);
    const retryContext = context();
    retryContext.metadata.set(PROJECT_VALIDATION_RETRIES, 5);
    assert.match(String(invokeCheck(projectValidationRetryLimitCheck, { repositoryPath: root }, retryContext)), /five times/);
    assert.equal(checkProjectValidations(undefined), "Project validation did not produce results.");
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
        { name: "Develop feature", description: "Receives validation feedback.", action: createTestAction("develop", (runtime) => {
          const feedback = runtime!.workflowContext.metadata.get(PROJECT_VALIDATION_FEEDBACK);
          assert.match(String(feedback), /tsc build failed/);
          assert.match(String(feedback), /src\/app\.ts\(1\): missing type/);
        }), next: "Validate project" },
        { name: "Commit feature", description: "Reached only after validation passes.", action: createTestAction("commit", () => { assert.equal(builds, 2); }) },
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
    const unstableContext = context();
    unstableContext.metadata.set(PROJECT_VALIDATION_RESULTS, results);
    assert.match(String(invokeCheck(projectValidationsPassedCheck, { repositoryPath: root }, unstableContext)), /changed while project checks ran/);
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
    }, { requiredChecks: ["compile"], minimumChecks: 1 });
    await invokeAction(action, { repositoryPath: root }, ctx);
    await invokeAction(action, { repositoryPath: root }, ctx);
    const evidence = ctx.metadata.get(PROJECT_VALIDATION_EVIDENCE) as { attempt: number; sourceFingerprint: string; sourceStable: boolean; outcome: string; checksRun: string[]; policy: { requiredChecks: string[]; minimumChecks?: number }; checks: { tool: string; passed: boolean; summary: string }[] }[];
    assert.deepEqual(evidence.map(({ attempt }) => attempt), [1, 2]);
    assert.equal(evidence[0]?.outcome, "checks-run");
    assert.deepEqual(evidence[0]?.checksRun, ["compile"]);
    assert.deepEqual(evidence[0]?.policy, { requiredChecks: ["compile"], minimumChecks: 1 });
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

test("an interrupted validator checkpoints completed, failed, and not-run evidence without validating the source", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}\n");
    await writeFile(join(root, ".eslintrc"), "{}\n");
    const ctx = context();
    ctx.id = "interrupted-validation-test";
    const action = createProjectValidationAction({
      compiler: { run: async () => ({ exitCode: 0 }) },
      linter: { run: async () => { throw new Error("eslint timed out: API_TOKEN=timeout-secret"); } },
    }, { requiredChecks: ["compile", "lint", "tests"], minimumChecks: 3 });
    await assert.rejects(async () => { await invokeAction(action, { repositoryPath: root }, ctx); }, /eslint timed out/u);

    const rawEvidence = ctx.metadata.get(PROJECT_VALIDATION_EVIDENCE);
    assert.ok(Array.isArray(rawEvidence));
    const evidence = rawEvidence as ProjectValidationEvidence[];
    const attempt = evidence.at(-1)!;
    assert.equal(attempt.outcome, "incomplete");
    assert.equal(attempt.scope, "repository");
    assert.ok(attempt.sourceFingerprint);
    assert.deepEqual(attempt.policy, { requiredChecks: ["compile", "lint", "tests"], minimumChecks: 3 });
    const checkEvidence = attempt.checkEvidence ?? [];
    assert.deepEqual(checkEvidence.map(({ check, status }) => [check, status]), [
      ["compile", "passed"],
      ["lint", "failed"],
      ["tests", "not-run"],
      ["security", "not-run"],
      ["container", "not-run"],
      ["lighthouse", "not-run"],
    ]);
    assert.ok(checkEvidence.every((check) => check.sourceFingerprint === attempt.sourceFingerprint));
    assert.ok(checkEvidence.every((check) => check.scope === "repository"));
    assert.equal(attempt.checks[0]?.tool, "tsc");
    assert.match(attempt.checks[1]!.summary, /API_TOKEN=\[REDACTED\]/u);
    assert.equal(ctx.metadata.has(PROJECT_VALIDATION_RESULTS), false);
    assert.equal(ctx.metadata.has(VALIDATED_SOURCE), false);
    assert.equal(invokeCheck(projectValidationsPassedCheck, { repositoryPath: root }, ctx), "Project validation did not produce results.");

    const stored = JSON.parse(await readFile(join(testRunsDirectory, `${ctx.id}.json`), "utf8"));
    assert.deepEqual(stored.metadata.projectValidationEvidence.at(-1), attempt);
    assert.ok(!JSON.stringify(stored).includes("timeout-secret"));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("configured Lighthouse results are retained in bounded validation evidence", async () => {
  const root = await project();
  try {
    await writeFile(join(root, ".software-factory.json"), JSON.stringify({ lighthouse: { url: "https://example.test" } }));
    const ctx = context();
    ctx.id = "lighthouse-validation-evidence-test";
    await invokeAction(createProjectValidationAction({
      lighthouse: {
        run: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({
            categories: { accessibility: { score: 1 }, performance: { score: 1 }, seo: { score: 1 }, "best-practices": { score: 1 } },
            audits: {},
          }),
        }),
      },
    }, { requiredChecks: ["lighthouse"], minimumChecks: 1 }), { repositoryPath: root }, ctx);
    const rawEvidence = ctx.metadata.get(PROJECT_VALIDATION_EVIDENCE);
    assert.ok(Array.isArray(rawEvidence));
    const evidence = rawEvidence as ProjectValidationEvidence[];
    const checkEvidence = evidence[0]!.checkEvidence ?? [];
    const lighthouse = checkEvidence.find((check) => check.check === "lighthouse");
    assert.deepEqual(lighthouse, {
      check: "lighthouse",
      status: "passed",
      sourceFingerprint: evidence[0]!.sourceFingerprint,
      scope: "repository",
      tool: "lighthouse",
      summary: "Lighthouse audit completed: accessibility 100, performance 100, seo 100, best-practices 100",
    });
    assert.deepEqual(evidence[0]!.checks.find((check) => check.tool === "lighthouse"), {
      tool: "lighthouse",
      passed: true,
      summary: "Lighthouse audit completed: accessibility 100, performance 100, seo 100, best-practices 100",
    });
    const stored = JSON.parse(await readFile(join(testRunsDirectory, `${ctx.id}.json`), "utf8"));
    assert.deepEqual(stored.metadata.projectValidationEvidence[0], evidence[0]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("configured security findings gate validation and persist source-bound evidence", async () => {
  const root = await project();
  try {
    await writeFile(join(root, ".software-factory.json"), JSON.stringify({ securityScan: { provider: "osv-scanner", policy: "blocking" } }));
    const ctx = context();
    ctx.id = "security-validation-test";
    const result = await invokeAction(createProjectValidationAction({ security: { run: async () => ({
      exitCode: 1,
      stdout: JSON.stringify({ results: [{ packages: [{ vulnerabilities: [{ id: "GHSA-test" }], groups: [{ ids: ["GHSA-test"] }] }] }] }),
    }) } }), { repositoryPath: root }, ctx);
    assert.equal(result, null);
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
    await invokeAction(createProjectValidationAction({ container: { run: async () => ({ exitCode: 1, stderr: "test failed" }) } }), { repositoryPath: root }, ctx);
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
    await invokeAction(createProjectValidationAction({ compiler: { run: async () => ({ exitCode: 1 }) } }), { repositoryPath: root }, ctx);
    assert.equal(ctx.metadata.get(PROJECT_VALIDATION_RETRIES), 1);
    assert.match(String(ctx.metadata.get(PROJECT_VALIDATION_FEEDBACK)), /tsc build failed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
