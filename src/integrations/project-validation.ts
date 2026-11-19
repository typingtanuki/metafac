import { detectCompiler, runCompiler, type CompileResult, type CompilerRuntime } from "./compilers.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import { detectLinters, runLinter, type LintResult, type LinterRuntime, type LinterTool } from "./linters.js";
import { detectTestFramework, runUnitTests, type TestFramework, type UnitTestResult, type UnitTestRuntime } from "./unit-tests.js";
import { runConfiguredSecurityScan, type SecurityScanResult, type SecurityScannerRuntime } from "./security-scan.js";
import { runConfiguredContainerCheck, type ContainerCheckResult, type ContainerRuntime } from "./container-check.js";
import { runConfiguredLighthouse, type LighthouseResult, type LighthouseRuntime } from "./lighthouse.js";
import { sanitizeDiagnosticText } from "./process-diagnostics.js";

export type ProjectValidationCheck = "compile" | "lint" | "tests" | "security" | "container" | "lighthouse";
export type ProjectValidationPolicy = { requiredChecks?: readonly ProjectValidationCheck[]; minimumChecks?: number };
export type ProjectValidationCheckStatus = "passed" | "failed" | "not-run" | "not-configured";
export type ProjectValidationCheckEvidence = {
  check: ProjectValidationCheck;
  status: ProjectValidationCheckStatus;
  sourceFingerprint: string;
  scope: string;
  tool?: string;
  summary: string;
};
export type ProjectValidationProgress = {
  outcome: "checks-run" | "no-checks" | "incomplete";
  checksRun: ProjectValidationCheck[];
  checkEvidence: ProjectValidationCheckEvidence[];
  policy: ProjectValidationPolicy;
  sourceFingerprint: string;
  sourceStable: boolean;
};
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
export type ProjectValidationRuntime = {
  compiler?: CompilerRuntime;
  linter?: LinterRuntime;
  tests?: UnitTestRuntime;
  security?: SecurityScannerRuntime;
  container?: ContainerRuntime;
  lighthouse?: LighthouseRuntime;
  onProgress?: (progress: ProjectValidationProgress) => void | Promise<void>;
};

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

class ProjectValidationProgressError extends Error {
  constructor(cause: unknown) {
    super("Could not persist project validation progress", { cause });
    this.name = "ProjectValidationProgressError";
  }
}

export async function runProjectValidations(
  repositoryPath: string,
  runtime: ProjectValidationRuntime = {},
  requestedPolicy: ProjectValidationPolicy = {},
): Promise<ProjectValidationResults> {
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Repository path is required");
  const policy = normalizePolicy(requestedPolicy);
  const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
  const checkEvidence: ProjectValidationCheckEvidence[] = PROJECT_VALIDATION_CHECKS.map((check) => ({
    check,
    status: "not-run",
    sourceFingerprint,
    scope: "repository",
    summary: "Not run because an earlier check may have been interrupted.",
  }));
  const progress: ProjectValidationProgress = {
    outcome: "incomplete",
    checksRun: [],
    checkEvidence,
    policy,
    sourceFingerprint,
    sourceStable: false,
  };
  const results: Omit<ProjectValidationResults, "outcome" | "checksRun" | "policy" | "sourceFingerprint" | "sourceStable"> = {};
  const report = async () => {
    try {
      await runtime.onProgress?.(progress);
    } catch (error) {
      throw new ProjectValidationProgressError(error);
    }
  };
  const evidenceFor = (check: ProjectValidationCheck) => {
    const existing = checkEvidence.find((item) => item.check === check && item.status === "not-run");
    if (existing) return existing;
    const additional: ProjectValidationCheckEvidence = {
      check,
      status: "not-run",
      sourceFingerprint,
      scope: "repository",
      summary: "Not run because an earlier check may have been interrupted.",
    };
    checkEvidence.push(additional);
    return additional;
  };
  const record = async (
    check: ProjectValidationCheck,
    tool: string,
    passed: boolean,
    summary: string,
    scope = "repository",
  ) => {
    const evidence = evidenceFor(check);
    evidence.status = passed ? "passed" : "failed";
    evidence.tool = tool;
    evidence.scope = scope;
    evidence.summary = sanitizeDiagnosticText(summary, 500);
    progress.checksRun.push(check);
    await report();
  };
  const notConfigured = async (check: ProjectValidationCheck, summary: string) => {
    const evidence = evidenceFor(check);
    evidence.status = "not-configured";
    evidence.summary = summary;
    await report();
  };
  const interrupted = async (check: ProjectValidationCheck, error: unknown, tool?: string): Promise<never> => {
    const evidence = evidenceFor(check);
    evidence.status = "failed";
    if (tool) evidence.tool = tool;
    evidence.summary = sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), 500);
    progress.checksRun.push(check);
    await report();
    throw error;
  };

  await report();
  try {
    const compiler = await detectCompiler(repositoryPath);
    results.compile = await runCompiler({ projectPath: repositoryPath, compiler }, runtime.compiler);
    await record("compile", results.compile.compiler, results.compile.passed, results.compile.summary);
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    if (!unsupported(error)) await interrupted("compile", error);
    await notConfigured("compile", "No supported compiler or build configuration was detected.");
  }

  let linters: LinterTool[];
  try {
    linters = await detectLinters(repositoryPath);
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    if (!unsupported(error)) await interrupted("lint", error);
    await notConfigured("lint", "No supported linter was detected.");
    linters = [];
  }
  if (!linters.length && checkEvidence.find((item) => item.check === "lint")?.status === "not-run") {
    await notConfigured("lint", "No supported linter was detected.");
  }
  if (linters.length) {
    results.lint = [];
    for (const linter of linters) {
      let result: LintResult;
      try {
        result = await runLinter({ projectPath: repositoryPath, tool: linter }, runtime.linter);
      } catch (error) {
        if (error instanceof ProjectValidationProgressError) throw error;
        await interrupted("lint", error, linter);
      }
      results.lint.push(result!);
      await record("lint", result!.tool, result!.passed, result!.summary);
    }
  }

  try {
    const framework = await detectTestFramework(repositoryPath);
    results.tests = await runUnitTests({ projectPath: repositoryPath, framework: framework as TestFramework }, runtime.tests);
    await record("tests", results.tests.framework, results.tests.passed, results.tests.summary, results.tests.scope);
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    if (!unsupported(error)) await interrupted("tests", error);
    await notConfigured("tests", "No supported test framework was detected.");
  }

  try {
    const security = await runConfiguredSecurityScan(repositoryPath, runtime.security);
    if (security) {
      results.security = security;
      await record("security", security.tool, security.passed, `${security.policy} policy: ${security.summary}`);
    } else await notConfigured("security", "No security scan is configured.");
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    await interrupted("security", error, "osv-scanner");
  }

  try {
    const container = await runConfiguredContainerCheck(repositoryPath, runtime.container);
    if (container) {
      results.container = container;
      await record("container", container.provider, container.passed, container.summary);
    } else await notConfigured("container", "No container check is configured.");
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    await interrupted("container", error);
  }

  try {
    const lighthouse = await runConfiguredLighthouse(repositoryPath, runtime.lighthouse);
    if (lighthouse) {
      results.lighthouse = lighthouse;
      await record("lighthouse", lighthouse.tool, lighthouse.passed, lighthouse.summary);
    } else await notConfigured("lighthouse", "No Lighthouse audit is configured.");
  } catch (error) {
    if (error instanceof ProjectValidationProgressError) throw error;
    await interrupted("lighthouse", error, "lighthouse");
  }

  const outcome = progress.checksRun.length ? "checks-run" : "no-checks";
  progress.outcome = outcome;
  progress.sourceStable = sourceFingerprint === await workingTreeFingerprint(repositoryPath);
  await report();
  return {
    ...results,
    outcome,
    checksRun: progress.checksRun,
    policy,
    sourceFingerprint,
    sourceStable: progress.sourceStable,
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
