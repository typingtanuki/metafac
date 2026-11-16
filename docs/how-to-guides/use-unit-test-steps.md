# Use unit-test workflow steps

**Use this guide when:** composing a standalone test step that runs the target project's tests through a detected or explicitly selected framework.

## Select and run

`runUnitTests(options, runtime?)` directly runs the selected/detected test framework and returns a normalized result. The workflow adapter `runUnitTestsStep` stores it as `unitTestResult`. Supported frameworks are Jest, Node's built-in test runner, and JUnit. If multiple frameworks are configured, pass `framework` explicitly (`jest`, `node`, or `junit`). Import the step from `metafac/workflow/steps/code/unit-tests`.

- Node projects run their `test` script when present; otherwise the step runs `node --test`.
- Jest runs offline with `--runInBand`.
- JUnit runs the Gradle wrapper's `test` task or Maven's batch `test` goal.

Install the selected runner or build tool in the project or on `PATH`. The default timeout is 60 seconds; the maximum is five minutes.

Test output is streamed to a retained temporary log. `runUnitTests` returns `outputFile` and `lineCount` with a concise summary; the workflow adapter surfaces the log path and only bounded, sanitized diagnostics on failure. Inspect the retained file when full test details are needed.
The workflow adapter requires a Git repository with a HEAD commit and rejects results when Git-addable source changes during the test run. The direct integration does not perform this comparison.

This integration is opt-in. A caller chooses whether to run it and composes it into their own workflow.

## Handle results

A nonzero test exit is a failed result, suitable for a gate or conditional route. Missing tools and timeouts throw instead of reporting success. Inject fake commands when testing; [`test/unit-tests.test.ts`](../../test/unit-tests.test.ts) covers detection, platform-specific wrapper selection, invocation, and failure handling.
