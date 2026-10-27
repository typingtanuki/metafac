import { failedProjectValidationChecks, runProjectValidations, type ProjectValidationCheck, type ProjectValidationPolicy, type ProjectValidationResults, type ProjectValidationRuntime } from "../../integrations/project-validation.js";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { PROJECT_VALIDATION_EVIDENCE, PROJECT_VALIDATION_FEEDBACK, PROJECT_VALIDATION_RESULTS, PROJECT_VALIDATION_RETRIES, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE } from "../metadata.js";
import type { Action } from "../types.js";

export type ProjectValidationEvidence = {
  attempt: number;
  sourceFingerprint: string;
  sourceStable: boolean;
  outcome: ProjectValidationResults["outcome"];
  checksRun: ProjectValidationCheck[];
  policy: ProjectValidationPolicy;
  checks: { tool: string; passed: boolean; summary: string }[];
};
type ProjectPath = { repositoryPath: string };


function validationEvidence(results: ProjectValidationResults, attempt: number): ProjectValidationEvidence {
  const checks: ProjectValidationEvidence["checks"] = [];
  if (results.compile) checks.push({ tool: results.compile.compiler, passed: results.compile.passed, summary: sanitizeDiagnosticText(results.compile.summary, 500) });
  for (const result of results.lint ?? []) checks.push({ tool: result.tool, passed: result.passed, summary: sanitizeDiagnosticText(result.summary, 500) });
  if (results.tests) checks.push({ tool: results.tests.framework, passed: results.tests.passed, summary: sanitizeDiagnosticText(results.tests.summary, 500) });
  if (results.security) checks.push({ tool: results.security.tool, passed: results.security.passed, summary: sanitizeDiagnosticText(`${results.security.policy} policy: ${results.security.summary}`, 500) });
  if (results.container) checks.push({ tool: results.container.provider, passed: results.container.passed, summary: sanitizeDiagnosticText(results.container.summary, 500) });
  if (results.lighthouse) checks.push({ tool: results.lighthouse.tool, passed: results.lighthouse.passed, summary: sanitizeDiagnosticText(results.lighthouse.summary, 500) });
  return { attempt, sourceFingerprint: results.sourceFingerprint, sourceStable: results.sourceStable, outcome: results.outcome, checksRun: results.checksRun, policy: results.policy, checks };
}

export function createProjectValidationAction(runtime: ProjectValidationRuntime = {}, policy: ProjectValidationPolicy = {}): Action<ProjectPath> {
  return {
    name: "Validate project",
    description: "Runs detected compiler, linter, test, security, container, and configured Lighthouse checks.",
    async execute(options) {
      const results = await runProjectValidations(options.repositoryPath ?? "", runtime, policy);
      options.context.metadata.set(PROJECT_VALIDATION_RESULTS, results);
      options.context.metadata.set(VALIDATED_SOURCE, results.sourceFingerprint);
      const attempt = options.context.steps.filter((step) => step.name === "Validate project").length ||
        Number(options.context.metadata.get(PROJECT_VALIDATION_RETRIES) ?? 0) + 1;
      const failures = failedProjectValidationChecks(results, {
        qualityReviewSource: options.context.metadata.get(QUALITY_REVIEW_SOURCE),
        requestReviewSource: options.context.metadata.get(REQUEST_REVIEW_SOURCE),
      });
      if (failures.length) {
        options.context.metadata.set(PROJECT_VALIDATION_FEEDBACK, failures.join("; "));
        options.context.metadata.set(PROJECT_VALIDATION_RETRIES, Number(options.context.metadata.get(PROJECT_VALIDATION_RETRIES) ?? 0) + 1);
      } else {
        options.context.metadata.delete(PROJECT_VALIDATION_FEEDBACK);
      }
      const history = options.context.metadata.get(PROJECT_VALIDATION_EVIDENCE);
      const attempts = Array.isArray(history) ? history.slice(-99) : [];
      attempts.push(validationEvidence(results, attempt));
      options.context.metadata.set(PROJECT_VALIDATION_EVIDENCE, attempts);
      await checkpointWorkflowRun(options.context);
    },
  };
}
