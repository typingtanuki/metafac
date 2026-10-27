import { detectCompiler, runCompiler, type CompileResult, type CompilerRuntime } from "./compilers.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import { detectLinters, runLinter, type LintResult, type LinterRuntime } from "./linters.js";
import { detectTestFramework, runUnitTests, type TestFramework, type UnitTestResult, type UnitTestRuntime } from "./unit-tests.js";
import { runConfiguredSecurityScan, type SecurityScanResult, type SecurityScannerRuntime } from "./security-scan.js";
import { runConfiguredContainerCheck, type ContainerCheckResult, type ContainerRuntime } from "./container-check.js";
import { runConfiguredLighthouse, type LighthouseResult, type LighthouseRuntime } from "./lighthouse.js";

export type ProjectValidationCheck = "compile" | "lint" | "tests" | "security" | "container" | "lighthouse";
export type ProjectValidationPolicy = { requiredChecks?: readonly ProjectValidationCheck[]; minimumChecks?: number };
export type ProjectValidationResults = {
  compile?: CompileResult;
  lint?: LintResult[];
  tests?: UnitTestResult;
  security?: SecurityScanResult;
  container?: ContainerCheckResult;
  lighthouse?: LighthouseResult;
  outcome: "checks-run" | "no-checks";
  checksRun: ProjectValidationCheck[];
  policy: ProjectValidationPolicy;
  sourceFingerprint: string;
  sourceStable: boolean;
};
export type ProjectValidationRuntime = { compiler?: CompilerRuntime; linter?: LinterRuntime; tests?: UnitTestRuntime; security?: SecurityScannerRuntime; container?: ContainerRuntime; lighthouse?: LighthouseRuntime };

function unsupported(error: unknown): boolean {
  return error instanceof Error && /No supported (build configuration|linter|test framework) detected/.test(error.message);
}

const PROJECT_VALIDATION_CHECKS: readonly ProjectValidationCheck[] = ["compile", "lint", "tests", "security", "container", "lighthouse"];

function normalizePolicy(policy: ProjectValidationPolicy): ProjectValidationPolicy {
  if (!policy || typeof policy !== "object") throw new Error("Project validation policy must be an object");
  const requiredChecks = policy.requiredChecks ?? [];
  if (!Array.isArray(requiredChecks) || requiredChecks.some((check) => !PROJECT_VALIDATION_CHECKS.includes(check))) {
    throw new Error(`Project validation requiredChecks must contain only: ${PROJECT_VALIDATION_CHECKS.join(", ")}`);
  }
  if (policy.minimumChecks !== undefined && (!Number.isInteger(policy.minimumChecks) || policy.minimumChecks < 1)) {
    throw new Error("Project validation minimumChecks must be a positive integer");
  }
  return {
    requiredChecks: [...new Set(requiredChecks)],
    ...(policy.minimumChecks === undefined ? {} : { minimumChecks: policy.minimumChecks }),
  };
}

export async function runProjectValidations(
  repositoryPath: string,
  runtime: ProjectValidationRuntime = {},
  requestedPolicy: ProjectValidationPolicy = {},
): Promise<ProjectValidationResults> {
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Repository path is required");
  const policy = normalizePolicy(requestedPolicy);
  const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
  const results: Omit<ProjectValidationResults, "sourceFingerprint" | "sourceStable" | "outcome" | "checksRun" | "policy"> = {};
  const checksRun: ProjectValidationCheck[] = [];
  try {
    const compiler = await detectCompiler(repositoryPath);
    results.compile = await runCompiler({ projectPath: repositoryPath, compiler }, runtime.compiler);
    checksRun.push("compile");
  } catch (error) { if (!unsupported(error)) throw error; }
  results.lint = [];
  for (const linter of await detectLinters(repositoryPath)) {
    results.lint.push(await runLinter({ projectPath: repositoryPath, tool: linter }, runtime.linter));
    checksRun.push("lint");
  }
  if (!results.lint.length) delete results.lint;
  try {
    const framework = await detectTestFramework(repositoryPath);
    results.tests = await runUnitTests({ projectPath: repositoryPath, framework: framework as TestFramework }, runtime.tests);
    checksRun.push("tests");
  } catch (error) { if (!unsupported(error)) throw error; }
  const security = await runConfiguredSecurityScan(repositoryPath, runtime.security);
  if (security) {
    results.security = security;
    checksRun.push("security");
  }
  const container = await runConfiguredContainerCheck(repositoryPath, runtime.container);
  if (container) {
    results.container = container;
    checksRun.push("container");
  }
  const lighthouse = await runConfiguredLighthouse(repositoryPath, runtime.lighthouse);
  if (lighthouse) {
    results.lighthouse = lighthouse;
    checksRun.push("lighthouse");
  }
  return {
    ...results,
    outcome: checksRun.length ? "checks-run" : "no-checks",
    checksRun,
    policy,
    sourceFingerprint,
    sourceStable: sourceFingerprint === await workingTreeFingerprint(repositoryPath),
  };
}





export type ProjectValidationReviewSources = { qualityReviewSource?: unknown; requestReviewSource?: unknown };

export function failedProjectValidationChecks(results: ProjectValidationResults, sources: ProjectValidationReviewSources = {}): string[] {
  const failures = [results.compile, ...(results.lint ?? []), results.tests, results.security, results.container, results.lighthouse]
    .filter((result) => result && !result.passed)
    .map((result) => result!.summary);
  if (results.outcome === "no-checks" || !results.checksRun.length) failures.unshift("No project validation checks were executed.");
  const missingRequiredChecks = (results.policy.requiredChecks ?? []).filter((check) => !results.checksRun.includes(check));
  if (missingRequiredChecks.length) failures.unshift(`Required project checks did not run: ${missingRequiredChecks.join(", ")}.`);
  if (results.policy.minimumChecks !== undefined && results.checksRun.length < results.policy.minimumChecks) {
    failures.unshift(`Project validation policy requires at least ${results.policy.minimumChecks} checks; ${results.checksRun.length} ran.`);
  }
  if (!results.sourceStable) failures.unshift("Source tree changed while project checks ran; review and validation must be repeated.");
  const { qualityReviewSource, requestReviewSource } = sources;
  if (typeof qualityReviewSource === "string" && typeof requestReviewSource === "string" &&
      (qualityReviewSource !== requestReviewSource || qualityReviewSource !== results.sourceFingerprint)) {
    failures.unshift("The source tree checked does not match the tree reviewed; review and validation must be repeated.");
  }
  return failures;
}

export function checkProjectValidations(results: ProjectValidationResults | undefined, sources?: ProjectValidationReviewSources): true | string {
  if (!results) return "Project validation did not produce results.";
  const failures = failedProjectValidationChecks(results, sources);
  if (results.outcome === "no-checks" || !results.checksRun.length) return failures.join(" ");
  return failures.length ? `Project checks failed: ${failures.join("; ")}` : true;
}
