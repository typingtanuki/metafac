import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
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
const inputSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path to the project to validate.").optional(),
}).describe("Optional repository path for project validation.");
const validationCheckSchema = z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"]).describe("Project validation check category.");
const projectValidationEvidenceSchema = z.array(z.object({
  attempt: z.number().describe("One-based attempt number for this validation run."),
  sourceFingerprint: z.string().describe("Fingerprint identifying the source tree validated in this attempt."),
  sourceStable: z.boolean().describe("Whether the source tree stayed stable during validation."),
  outcome: z.enum(["checks-run", "no-checks"]).describe("Whether checks were run or none were available."),
  checksRun: z.array(validationCheckSchema).describe("Check categories run during this attempt."),
  policy: z.object({
    requiredChecks: z.array(validationCheckSchema).describe("Check categories required by the validation policy.").readonly().optional(),
  }).describe("Policy applied when evaluating validation results."),
  checks: z.array(z.object({
    tool: z.string().describe("Tool or framework used for this check."),
    passed: z.boolean().describe("Whether the check passed."),
    summary: z.string().describe("Sanitized diagnostic summary for the check."),
  }).describe("Result summary for an individual validation check.")).describe("Individual tool results from this attempt."),
}).describe("Validation evidence recorded for one workflow attempt.")).describe("Validation evidence history, ordered by attempt.").optional();
const contextSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path selected for the project.").optional(),
  [PROJECT_VALIDATION_RETRIES]: z.number().describe("Number of validation retries already performed.").optional(),
  [QUALITY_REVIEW_SOURCE]: z.string().describe("Working-tree fingerprint reviewed for code quality.").optional(),
  [REQUEST_REVIEW_SOURCE]: z.string().describe("Working-tree fingerprint reviewed for request compliance.").optional(),
  [PROJECT_VALIDATION_EVIDENCE]: projectValidationEvidenceSchema.describe("Recorded project validation evidence."),
}).describe("Repository, review fingerprints, retry count, and validation history.");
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

type ProjectPath = { repositoryPath: string };
export function createProjectValidationAction(runtime: ProjectValidationRuntime = {}, policy: ProjectValidationPolicy = {}): Action<ProjectPath, typeof inputSchema, typeof contextSchema> {
  return {
    id: "validate-project",
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title: "Validate project", summary: "Runs configured project checks.", description: "Runs detected compiler, linter, test, security, container, and configured Lighthouse checks.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
    },
    async run(input, context, actionRuntime) {
      if (!actionRuntime) throw new Error("Validate project requires workflow runtime context");
      const repositoryPath = input.repositoryPath ?? context.repositoryPath;
      if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
      const workflowContext = actionRuntime.workflowContext;
      workflowContext.metadata.delete(VALIDATED_SOURCE);
      const results = await runProjectValidations(repositoryPath, runtime, policy);
      workflowContext.metadata.set(PROJECT_VALIDATION_RESULTS, results);
      const attempt = workflowContext.steps.filter((step) => step.name === "Validate project").length ||
        Number(context[PROJECT_VALIDATION_RETRIES] ?? 0) + 1;
      const failures = failedProjectValidationChecks(results, {
        qualityReviewSource: context[QUALITY_REVIEW_SOURCE],
        requestReviewSource: context[REQUEST_REVIEW_SOURCE],
      });
      if (failures.length) workflowContext.metadata.delete(VALIDATED_SOURCE);
      else workflowContext.metadata.set(VALIDATED_SOURCE, results.sourceFingerprint);
      if (failures.length) {
        workflowContext.metadata.set(PROJECT_VALIDATION_FEEDBACK, failures.join("; "));
        workflowContext.metadata.set(PROJECT_VALIDATION_RETRIES, Number(context[PROJECT_VALIDATION_RETRIES] ?? 0) + 1);
      } else {
        workflowContext.metadata.delete(PROJECT_VALIDATION_FEEDBACK);
      }
      const history = context[PROJECT_VALIDATION_EVIDENCE];
      const attempts = Array.isArray(history) ? history.slice(-99) : [];
      attempts.push(validationEvidence(results, attempt));
      workflowContext.metadata.set(PROJECT_VALIDATION_EVIDENCE, attempts);
      await checkpointWorkflowRun(workflowContext);
      return null;
    },
  };
}
