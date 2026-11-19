import { z } from "zod";
import { checkProjectValidations, type ProjectValidationResults } from "../../integrations/project-validation.js";
import { PROJECT_VALIDATION_RESULTS, PROJECT_VALIDATION_RETRIES, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE } from "../metadata.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

type ProjectPath = { repositoryPath: string };

export function checkProjectValidationRetryLimit(retries: unknown): true | string {
  return typeof retries === "number" && retries >= 5
    ? "Project checks failed five times; stopping before another implementation retry."
    : true;
}

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Repository directory whose project checks were collected.") }).describe("Optional repository path associated with project validation.");
const validationContextSchema = z.object({
  [PROJECT_VALIDATION_RESULTS]: z.object({
    compile: z.object({ compiler: z.enum(["tsc", "javac", "gradle"]).describe("Compiler or build tool used."), passed: z.boolean().describe("Whether compilation succeeded."), exitCode: z.number().describe("Compiler process exit code."), summary: z.string().describe("Human-readable compilation result.") }).optional().describe("Compilation result, when run."),
    lint: z.array(z.object({ tool: z.enum(["eslint", "biome", "ktlint", "prettier"]).describe("Linter or formatter used."), passed: z.boolean().describe("Whether linting succeeded."), exitCode: z.number().describe("Tool process exit code."), summary: z.string().describe("Human-readable lint result.") }).describe("One lint tool result.")).optional().describe("Lint results, when linting ran."),
    tests: z.object({ framework: z.enum(["jest", "node", "junit"]).describe("Test framework used."), passed: z.boolean().describe("Whether the test run succeeded."), exitCode: z.number().describe("Test process exit code."), summary: z.string().describe("Human-readable test result.") }).optional().describe("Test result, when tests ran."),
    security: z.object({
      tool: z.literal("osv-scanner").describe("Security scanner that produced this result."),
      policy: z.enum(["blocking", "advisory"]).describe("Whether findings block validation or are advisory."),
      passed: z.boolean().describe("Whether the security check passed its policy."),
      vulnerabilityCount: z.number().describe("Number of vulnerabilities reported."),
      affectedPackageCount: z.number().describe("Number of packages affected by vulnerabilities."),
      summary: z.string().describe("Human-readable security result."),
    }).optional().describe("Dependency vulnerability scan result, when run."),
    container: z.object({
      provider: z.enum(["docker", "podman"]).describe("Container provider used."),
      passed: z.boolean().describe("Whether the container check succeeded."),
      exitCode: z.number().describe("Container command exit code."),
      summary: z.string().describe("Human-readable container result."),
    }).optional().describe("Container validation result, when run."),
    lighthouse: z.object({ tool: z.literal("lighthouse").describe("Performance audit tool used."), passed: z.boolean().describe("Whether the Lighthouse audit passed."), summary: z.string().describe("Human-readable Lighthouse result.") }).optional().describe("Lighthouse audit result, when run."),
    outcome: z.enum(["checks-run", "no-checks"]).describe("Whether validation ran checks or found none configured."),
    checksRun: z.array(z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"]).describe("Validation check category.")).describe("Categories of checks executed."),
    policy: z.object({
      requiredChecks: z.array(z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"]).describe("Required validation check category.")).optional().describe("Checks required by validation policy, when configured."),
      minimumChecks: z.number().optional().describe("Minimum number of checks required by policy."),
    }).describe("Policy used to assess validation results."),
    sourceFingerprint: z.string().describe("Fingerprint of the source tree that was validated."),
    sourceStable: z.boolean().describe("Whether the source remained stable during validation."),
  }).optional().describe("Results produced by the project-validation action, absent after an interrupted run."),
  [QUALITY_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the quality reviewer."),
  [REQUEST_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the request-compliance reviewer."),
}).describe("Workflow context with validation results and review source snapshots.");
const retryContextSchema = z.object({ [PROJECT_VALIDATION_RETRIES]: z.number().optional().describe("Number of failed project-validation retry cycles so far.") }).describe("Retry count used to stop repeated project validation failures.");

export const projectValidationsPassedCheck: Check<ProjectPath, typeof inputSchema, typeof validationContextSchema> = {
  id: "project-validations-passed",
  inputSchema,
  contextSchema: validationContextSchema,
  describe: () => checkMetadata(
    "Project checks passed",
    "Purely checks compiler, linter, test, security, container, and Lighthouse results stored by the validation action.",
    "Evaluates stored project validation results and confirms the reviews apply to the validated source snapshot.",
  ),
  evaluate: (_input, context) => checkProjectValidations(
    context[PROJECT_VALIDATION_RESULTS] as ProjectValidationResults | undefined,
    {
      qualityReviewSource: context[QUALITY_REVIEW_SOURCE],
      requestReviewSource: context[REQUEST_REVIEW_SOURCE],
    },
  ),
};

export const projectValidationRetryLimitCheck: Check<FactoryOptions, typeof inputSchema, typeof retryContextSchema> = {
  id: "project-validation-retry-limit",
  inputSchema,
  contextSchema: retryContextSchema,
  describe: () => checkMetadata(
    "Project validation retry limit",
    "Stops implementation retries after five validation failures.",
    "Stops another implementation retry after five project validation failures.",
  ),
  evaluate: (_input, context) => checkProjectValidationRetryLimit(context[PROJECT_VALIDATION_RETRIES]),
};
