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

const inputSchema = z.object({ repositoryPath: z.string().optional() });
const validationContextSchema = z.object({
  [PROJECT_VALIDATION_RESULTS]: z.object({
    compile: z.object({ compiler: z.enum(["tsc", "javac", "gradle"]), passed: z.boolean(), exitCode: z.number(), summary: z.string() }).optional(),
    lint: z.array(z.object({ tool: z.enum(["eslint", "biome", "ktlint", "prettier"]), passed: z.boolean(), exitCode: z.number(), summary: z.string() })).optional(),
    tests: z.object({ framework: z.enum(["jest", "node", "junit"]), passed: z.boolean(), exitCode: z.number(), summary: z.string() }).optional(),
    security: z.object({
      tool: z.literal("osv-scanner"),
      policy: z.enum(["blocking", "advisory"]),
      passed: z.boolean(),
      vulnerabilityCount: z.number(),
      affectedPackageCount: z.number(),
      summary: z.string(),
    }).optional(),
    container: z.object({
      provider: z.enum(["docker", "podman"]),
      passed: z.boolean(),
      exitCode: z.number(),
      summary: z.string(),
    }).optional(),
    lighthouse: z.object({ tool: z.literal("lighthouse"), passed: z.boolean(), summary: z.string() }).optional(),
    outcome: z.enum(["checks-run", "no-checks"]),
    checksRun: z.array(z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"])),
    policy: z.object({
      requiredChecks: z.array(z.enum(["compile", "lint", "tests", "security", "container", "lighthouse"])).optional(),
      minimumChecks: z.number().optional(),
    }),
    sourceFingerprint: z.string(),
    sourceStable: z.boolean(),
  }),
  [QUALITY_REVIEW_SOURCE]: z.string().optional(),
  [REQUEST_REVIEW_SOURCE]: z.string().optional(),
});
const retryContextSchema = z.object({ [PROJECT_VALIDATION_RETRIES]: z.number().optional() });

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
