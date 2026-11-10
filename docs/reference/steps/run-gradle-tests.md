# Run Gradle tests

## Behavior

Runs the Gradle `test` task using the repository wrapper when available, otherwise `gradle`. Standard output and standard error are combined in a temporary file. The operation prints the last 30 lines by default (configurable with `tailLines`), then prints the full output path, total line count, and exit code. The log file remains available for inspection.

The workflow Action records the structured `gradleTestResult` metadata and fails when the command exits nonzero.

## Requirements and parameters

Requires `projectPath` for a Gradle repository and a wrapper or `gradle` executable. Optional `tailLines` controls only the printed summary; it does not truncate the stored log.

Direct operation: `metafac/integrations/gradle-tests` (`runGradleTests`). Workflow Step: `metafac/workflow/steps/code/gradle-tests` (`runGradleTestsStep`). Implementation: `src/integrations/gradle-tests.ts` and `src/workflow/steps/code/gradle-tests.ts`.
