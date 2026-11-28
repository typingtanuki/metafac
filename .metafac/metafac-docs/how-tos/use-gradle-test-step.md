---

id: "use-gradle-test-step"
title: "Run the Gradle test operation"
revision: 2
trailingNewlines: 1
description: "How-to for Run the Gradle test operation; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run the Gradle test operation

`metafac::gradle_tests::run_gradle_tests_with_system_runner` runs the Gradle `test` task through `gradlew` when present, otherwise through `gradle`. Supply `GradleTestOptions` with the project path and optional retained-output tail length; the lower-level `run_gradle_tests` accepts an injected command runner.

The operation captures combined stdout/stderr in a temporary output file and reports the log path, line count, and exit status. It does not compare source fingerprints before and after execution. For workflow composition, call it from a caller-owned `WorkflowAction` or evaluate the result in a caller-owned `WorkflowCheck`; the Rust crate does not provide `runGradleTestsStep`.

This executes project-controlled Gradle build logic and tests locally. Review the repository before running it; a Gradle wrapper or `gradle` must be available. Command output is untrusted and may contain sensitive data; inspect retained logs accordingly. See the [Rust module contract](../../rust/src/gradle_tests.rs).
