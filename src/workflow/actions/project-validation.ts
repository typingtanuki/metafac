import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import {
  failedProjectValidationChecks,
  runProjectValidations,
  type ProjectValidationCheck,
  type ProjectValidationCheckEvidence,
  type ProjectValidationPolicy,
  type ProjectValidationProgress,
  type ProjectValidationResults,
  type ProjectValidationRuntime,
} from "../../integrations/project-validation.js";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";
import { checkpointWorkflowRun } from "../run-store.js";
import {
  PROJECT_VALIDATION_EVIDENCE,
  PROJECT_VALIDATION_FEEDBACK,
  PROJECT_VALIDATION_RESULTS,
  PROJECT_VALIDATION_RETRIES,
  QUALITY_REVIEW_SOURCE,
  REQUEST_REVIEW_SOURCE,
  VALIDATED_SOURCE,
} from "../metadata.js";
import type { Action } from "../types.js";

export type ProjectValidationEvidence = {
  attempt: number;
  sourceFingerprint: string;
  sourceStable: boolean;
  outcome: ProjectValidationResults["outcome"] | "incomplete";
  checksRun: ProjectValidationCheck[];
  policy: ProjectValidationPolicy;
  checks: { tool: string; passed: boolean; summary: string }[];
  scope?: "repository";
  checkEvidence?: ProjectValidationCheckEvidence[];
};

const inputSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path to the project to validate.").optional(),
}).describe("Optional repository path for project validation.");
const validationCheckSchema = z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"]).describe("Project validation check category.");
const projectValidationEvidenceSchema = z.array(z.object({
  attempt: z.number().describe("One-based attempt number for this validation run."),
  sourceFingerprint: z.string().describe("Fingerprint identifying the source tree validated in this attempt."),
  sourceStable: z.boolean().describe("Whether the source tree stayed stable during validation."),
  scope: z.string().optional().describe("Repository scope of this validation evidence."),
  outcome: z.enum(["checks-run", "no-checks", "incomplete"]).describe("Whether validation completed, found no checks, or stopped after an interrupted check."),
  checksRun: z.array(validationCheckSchema).describe("Check categories executed or attempted during this validation attempt."),
  policy: z.object({
    requiredChecks: z.array(validationCheckSchema).describe("Check categories required by the validation policy.").readonly().optional(),
    minimumChecks: z.number().describe("Minimum number of checks required by policy.").optional(),
  }).describe("Policy applied when evaluating validation results."),
  checks: z.array(z.object({
    tool: z.string().describe("Tool or framework used for this check."),
    passed: z.boolean().describe("Whether the check passed."),
    summary: z.string().describe("Sanitized diagnostic summary for the check."),
  }).describe("Result summary for an individual validation check.")).describe("Individual tool results from this attempt."),
  checkEvidence: z.array(z.object({
    check: validationCheckSchema,
    status: z.enum(["passed", "failed", "not-run", "not-configured"]),
    sourceFingerprint: z.string(),
    scope: z.string(),
    tool: z.string().optional(),
    summary: z.string(),
  })).optional().describe("Per-check execution status, including checks not run after interruption."),
}).describe("Validation evidence recorded for one workflow attempt.")).describe("Validation history, ordered by attempt.").optional();
const contextSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path selected for the project.").optional(),
  [PROJECT_VALIDATION_RETRIES]: z.number().describe("Number of validation retries already performed.").optional(),
  [QUALITY_REVIEW_SOURCE]: z.string().describe("Working-tree fingerprint reviewed for code quality.").optional(),
  [REQUEST_REVIEW_SOURCE]: z.string().describe("Working-tree fingerprint reviewed for request compliance.").optional(),
  [PROJECT_VALIDATION_EVIDENCE]: projectValidationEvidenceSchema.describe("Recorded project validation evidence."),
}).describe("Repository, review fingerprints, retry count, and validation history.");

function validationEvidence(progress: ProjectValidationProgress, attempt: number): ProjectValidationEvidence {
  return {
    attempt,
    sourceFingerprint: progress.sourceFingerprint,
    sourceStable: progress.sourceStable,
    scope: "repository",
    outcome: progress.outcome,
    checksRun: progress.checksRun,
    policy: progress.policy,
    checks: progress.checkEvidence.flatMap((check) =>
      (check.status === "passed" || check.status === "failed") && check.tool
        ? [{
            tool: check.tool,
            passed: check.status === "passed",
            summary: sanitizeDiagnosticText(check.summary, 500),
          }]
        : [],
    ),
    checkEvidence: progress.checkEvidence.map((check) => ({
      ...check,
      summary: sanitizeDiagnosticText(check.summary, 500),
    })),
  };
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
      workflowContext.metadata.delete(PROJECT_VALIDATION_RESULTS);
      const attempt = workflowContext.steps.filter((step) => step.name === "Validate project").length ||
        Number(context[PROJECT_VALIDATION_RETRIES] ?? 0) + 1;
      const history = context[PROJECT_VALIDATION_EVIDENCE];
      const priorAttempts = Array.isArray(history) ? history.slice(-99) : [];
      const configuredProgress = runtime.onProgress;
      const results = await runProjectValidations(repositoryPath, {
        ...runtime,
        onProgress: async (progress) => {
          const attempts = [...priorAttempts, validationEvidence(progress, attempt)].slice(-100);
          workflowContext.metadata.set(PROJECT_VALIDATION_EVIDENCE, attempts);
          const failures = progress.checkEvidence
            .filter((check) => check.status === "failed")
            .map((check) => check.summary);
          if (failures.length) workflowContext.metadata.set(PROJECT_VALIDATION_FEEDBACK, failures.join("; "));
          await checkpointWorkflowRun(workflowContext);
          await configuredProgress?.(progress);
        },
      }, policy);
      workflowContext.metadata.set(PROJECT_VALIDATION_RESULTS, results);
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
      await checkpointWorkflowRun(workflowContext);
      return null;
    },
  };
}
