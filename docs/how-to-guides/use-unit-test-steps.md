# Use unit-test workflow steps

**Use this guide when:** composing a standalone test step that runs the target project's tests through a detected or explicitly selected framework.

## Select and run

`runUnitTestsStep` stores a normalized result as `unitTestResult`. It supports Jest, Node's built-in test runner, and JUnit. If multiple frameworks are configured, pass `framework` explicitly (`jest`, `node`, or `junit`).

- Node projects run their `test` script when present; otherwise the step runs `node --test`.
- Jest runs offline with `--runInBand`.
- JUnit runs the Gradle wrapper's `test` task or Maven's batch `test` goal.

Install the selected runner or build tool in the project or on `PATH`. The default timeout is 60 seconds; the maximum is five minutes.

This reusable integration is separate from the registered feature workflows, which each declare their own explicit technology commands.

## Handle results

A nonzero test exit is a failed result, suitable for a gate or conditional route. Missing tools and timeouts throw instead of reporting success. Inject fake commands when testing; [`test/unit-tests.test.ts`](../../test/unit-tests.test.ts) covers detection, platform-specific wrapper selection, invocation, and failure handling.
