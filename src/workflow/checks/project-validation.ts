import { checkProjectValidations, type ProjectValidationResults } from "../../integrations/project-validation.js";
import { PROJECT_VALIDATION_RESULTS, PROJECT_VALIDATION_RETRIES, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE } from "../metadata.js";
import type { Check } from "../types.js";

type ProjectPath = { repositoryPath: string };
type Context = { metadata: ReadonlyMap<string, unknown> };

export function projectValidationsPassed(options: { context: Context }): true | string {
  return checkProjectValidations(
    options.context.metadata.get(PROJECT_VALIDATION_RESULTS) as ProjectValidationResults | undefined,
    {
      qualityReviewSource: options.context.metadata.get(QUALITY_REVIEW_SOURCE),
      requestReviewSource: options.context.metadata.get(REQUEST_REVIEW_SOURCE),
    },
  );
}

export function checkProjectValidationRetryLimit(retries: unknown): true | string {
  return typeof retries === "number" && retries >= 5
    ? "Project checks failed five times; stopping before another implementation retry."
    : true;
}

export function projectValidationRetryLimit(options: { context: Context }): true | string {
  return checkProjectValidationRetryLimit(options.context.metadata.get(PROJECT_VALIDATION_RETRIES));
}

export const projectValidationsPassedCheck: Check<ProjectPath> = {
  name: "Project checks passed",
  description: "Purely checks compiler, linter, test, security, container, and Lighthouse results stored by the validation action.",
  requiresMetadata: [PROJECT_VALIDATION_RESULTS],
  check: projectValidationsPassed,
};
export const projectValidationRetryLimitCheck: Check<ProjectPath> = {
  name: "Project validation retry limit",
  description: "Stops implementation retries after five validation failures.",
  check: projectValidationRetryLimit,
};
