import { detectCompiler, runCompiler, type CompileResult, type CompilerRuntime } from "./compilers.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import { detectLinters, runLinter, type LintResult, type LinterRuntime } from "./linters.js";
import { detectTestFramework, runUnitTests, type TestFramework, type UnitTestResult, type UnitTestRuntime } from "./unit-tests.js";
import { runConfiguredSecurityScan, type SecurityScanResult, type SecurityScannerRuntime } from "./security-scan.js";
import { runConfiguredContainerCheck, type ContainerCheckResult, type ContainerRuntime } from "./container-check.js";
import { runConfiguredLighthouse, type LighthouseResult, type LighthouseRuntime } from "./lighthouse.js";

export type ProjectValidationResults = { compile?: CompileResult; lint?: LintResult[]; tests?: UnitTestResult; security?: SecurityScanResult; container?: ContainerCheckResult; lighthouse?: LighthouseResult; sourceFingerprint: string; sourceStable: boolean };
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





export type ProjectValidationReviewSources = { qualityReviewSource?: unknown; requestReviewSource?: unknown };

export function failedProjectValidationChecks(results: ProjectValidationResults, sources: ProjectValidationReviewSources = {}): string[] {
  const failures = [results.compile, ...(results.lint ?? []), results.tests, results.security, results.container, results.lighthouse]
    .filter((result) => result && !result.passed)
    .map((result) => result!.summary);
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
  return failures.length ? `Project checks failed: ${failures.join("; ")}` : true;
}
