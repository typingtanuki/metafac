# Use unit-test workflow steps

`runUnitTestsStep` selects Jest, Node's built-in test runner, or JUnit from project configuration and stores a normalized result as `unitTestResult`. If multiple frameworks are configured, pass `framework` explicitly (`jest`, `node`, or `junit`). A Node project with a `test` script runs that script; otherwise the step runs `node --test`. Jest runs offline with `--runInBand`. JUnit runs the Gradle wrapper's `test` task or Maven's batch `test` goal.

The default timeout is 60 seconds, with a maximum of five minutes. Install the selected runner/build tool in the project or on `PATH`. The step reports nonzero test exits as failed results and throws for missing tools or timeouts.
