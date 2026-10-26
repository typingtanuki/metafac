import type { Action, Check, Step } from "../workflow/types.js";
import { PROJECT_VALIDATION_EVIDENCE, PROJECT_VALIDATION_FEEDBACK, PROJECT_VALIDATION_RESULTS, PROJECT_VALIDATION_RETRIES, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE } from "../workflow/metadata.js";
import { detectCompiler, runCompiler, type CompileResult, type CompilerRuntime } from "./compilers.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import { sanitizeDiagnosticText } from "./process-diagnostics.js";
import { checkpointWorkflowRun } from "../workflow/run-store.js";
import { detectLinters, runLinter, type LintResult, type LinterRuntime } from "./linters.js";
import { detectTestFramework, runUnitTests, type TestFramework, type UnitTestResult, type UnitTestRuntime } from "./unit-tests.js";
import { runConfiguredSecurityScan, type SecurityScanResult, type SecurityScannerRuntime } from "./security-scan.js";
import { runConfiguredContainerCheck, type ContainerCheckResult, type ContainerRuntime } from "./container-check.js";
import { runConfiguredLighthouse, type LighthouseResult, type LighthouseRuntime } from "./lighthouse.js";

type ProjectPath = { repositoryPath: string };
export type ProjectValidationResults = { compile?: CompileResult; lint?: LintResult[]; tests?: UnitTestResult; security?: SecurityScanResult; container?: ContainerCheckResult; lighthouse?: LighthouseResult; sourceFingerprint: string; sourceStable: boolean };
export type ProjectValidationEvidence = { attempt: number; sourceFingerprint: string; sourceStable: boolean; checks: { tool: string; passed: boolean; summary: string }[] };
export type ProjectValidationRuntime = { compiler?: CompilerRuntime; linter?: LinterRuntime; tests?: UnitTestRuntime; security?: SecurityScannerRuntime; container?: ContainerRuntime; lighthouse?: LighthouseRuntime };

function unsupported(error: unknown): boolean {
  return error instanceof Error && /No supported (build configuration|linter|test framework) detected/.test(error.message);
}
export async function runProjectValidations(repositoryPath: string, runtime: ProjectValidationRuntime = {}): Promise<ProjectValidationResults> {
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Repository path is required");
  const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
  const results: Omit<ProjectValidationResults, "sourceFingerprint" | "sourceStable"> = {};
  try {
    const compiler = await detectCompiler(repositoryPath);
    results.compile = await runCompiler({ projectPath: repositoryPath, compiler }, runtime.compiler);
  } catch (error) { if (!unsupported(error)) throw error; }
  results.lint = [];
  for (const linter of await detectLinters(repositoryPath)) {
    results.lint.push(await runLinter({ projectPath: repositoryPath, tool: linter }, runtime.linter));
  }
  if (!results.lint.length) delete results.lint;
  try {
    const framework = await detectTestFramework(repositoryPath);
    results.tests = await runUnitTests({ projectPath: repositoryPath, framework: framework as TestFramework }, runtime.tests);
  } catch (error) { if (!unsupported(error)) throw error; }
  const security = await runConfiguredSecurityScan(repositoryPath, runtime.security);
  if (security) results.security = security;
  const container = await runConfiguredContainerCheck(repositoryPath, runtime.container);
  if (container) results.container = container;
  const lighthouse = await runConfiguredLighthouse(repositoryPath, runtime.lighthouse);
  if (lighthouse) results.lighthouse = lighthouse;
  return { ...results, sourceFingerprint, sourceStable: sourceFingerprint === await workingTreeFingerprint(repositoryPath) };
}

function failedChecks(results: ProjectValidationResults, metadata?: ReadonlyMap<string, unknown>): string[] {
  const failures = [results.compile, ...(results.lint ?? []), results.tests, results.security, results.container, results.lighthouse].filter((result) => result && !result.passed).map((result) => result!.summary);
  if (!results.sourceStable) failures.unshift("Source tree changed while project checks ran; review and validation must be repeated.");
  const qualitySource = metadata?.get(QUALITY_REVIEW_SOURCE);
  const requestSource = metadata?.get(REQUEST_REVIEW_SOURCE);
  if (typeof qualitySource === "string" && typeof requestSource === "string" &&
      (qualitySource !== requestSource || qualitySource !== results.sourceFingerprint)) {
    failures.unshift("The source tree checked does not match the tree reviewed; review and validation must be repeated.");
  }
  return failures;
}

function validationEvidence(results: ProjectValidationResults, attempt: number): ProjectValidationEvidence {
  const checks: ProjectValidationEvidence["checks"] = [];
  if (results.compile) checks.push({ tool: results.compile.compiler, passed: results.compile.passed, summary: sanitizeDiagnosticText(results.compile.summary, 500) });
  for (const result of results.lint ?? []) checks.push({ tool: result.tool, passed: result.passed, summary: sanitizeDiagnosticText(result.summary, 500) });
  if (results.tests) checks.push({ tool: results.tests.framework, passed: results.tests.passed, summary: sanitizeDiagnosticText(results.tests.summary, 500) });
  if (results.security) checks.push({ tool: results.security.tool, passed: results.security.passed, summary: sanitizeDiagnosticText(`${results.security.policy} policy: ${results.security.summary}`, 500) });
  if (results.container) checks.push({ tool: results.container.provider, passed: results.container.passed, summary: sanitizeDiagnosticText(results.container.summary, 500) });
  if (results.lighthouse) checks.push({ tool: results.lighthouse.tool, passed: results.lighthouse.passed, summary: sanitizeDiagnosticText(results.lighthouse.summary, 500) });
  return { attempt, sourceFingerprint: results.sourceFingerprint, sourceStable: results.sourceStable, checks };
}

export function projectValidationsPassed(options: { context: { metadata: ReadonlyMap<string, unknown> } }): true | string {
  const results = options.context.metadata.get(PROJECT_VALIDATION_RESULTS) as ProjectValidationResults | undefined;
  if (!results) return "Project validation did not produce results.";
  const failures = failedChecks(results, options.context.metadata);
  return failures.length ? `Project checks failed: ${failures.join("; ")}` : true;
}

export function projectValidationRetryLimit(options: { context: { metadata: ReadonlyMap<string, unknown> } }): true | string {
  const failures = options.context.metadata.get(PROJECT_VALIDATION_RETRIES);
  return typeof failures === "number" && failures >= 5 ? "Project checks failed five times; stopping before another implementation retry." : true;
}

export function createProjectValidationAction(runtime: ProjectValidationRuntime = {}): Action<ProjectPath> {
  return {
    name: "Validate project",
    description: "Runs detected compiler, linter, test, security, container, and configured Lighthouse checks.",
    async execute(options) {
      const results = await runProjectValidations(options.repositoryPath ?? "", runtime);
      options.context.metadata.set(PROJECT_VALIDATION_RESULTS, results);
      options.context.metadata.set(VALIDATED_SOURCE, results.sourceFingerprint);
      const attempt = options.context.steps.filter((step) => step.name === "Validate project").length ||
        Number(options.context.metadata.get(PROJECT_VALIDATION_RETRIES) ?? 0) + 1;
      const failures = failedChecks(results, options.context.metadata);
      if (failures.length) {
        options.context.metadata.set(PROJECT_VALIDATION_FEEDBACK, failures.join("; "));
        options.context.metadata.set(PROJECT_VALIDATION_RETRIES, Number(options.context.metadata.get(PROJECT_VALIDATION_RETRIES) ?? 0) + 1);
      } else {
        options.context.metadata.delete(PROJECT_VALIDATION_FEEDBACK);
        if (!results.compile && !results.lint?.length && !results.tests && !results.security && !results.container && !results.lighthouse) console.log("No supported project checks detected; skipping validation.");
      }
      const history = options.context.metadata.get(PROJECT_VALIDATION_EVIDENCE);
      const attempts = Array.isArray(history) ? history.slice(-99) : [];
      attempts.push(validationEvidence(results, attempt));
      options.context.metadata.set(PROJECT_VALIDATION_EVIDENCE, attempts);
      await checkpointWorkflowRun(options.context);
    },
  };
}
export const projectValidationsPassedCheck: Check<ProjectPath> = {
  name: "Project checks passed",
  description: "Purely checks compiler, linter, test, security, container, and Lighthouse results stored by the validation action.",
  check: projectValidationsPassed,
};
export const projectValidationRetryLimitCheck: Check<ProjectPath> = {
  name: "Project validation retry limit",
  description: "Stops implementation retries after five validation failures.",
  check: projectValidationRetryLimit,
};
export function createProjectValidationStep(runtime: ProjectValidationRuntime = {}): Step<ProjectPath> {
  return {
    name: "Validate project",
    description: "Runs detected build, lint, unit-test, and configured security, container, or Lighthouse checks before review and commit.",
    action: createProjectValidationAction(runtime),
    postExecutionGate: projectValidationRetryLimitCheck,
    next: { check: projectValidationsPassedCheck, onPass: "Commit feature", onFailure: "Develop feature" },
  };
}
export const projectValidationStep = createProjectValidationStep();
