# Kotlin Multiplatform target test steps

`createKmpTestSteps(targets, runtime?)` from `metafac/workflow/steps/code/kmp-tests` returns one caller-composable step. `targets` is a non-empty list of `{ target, task }` pairs, for example `[{ target: "JVM", task: "jvmTest" }, { target: "iOS Simulator", task: ":shared:iosSimulatorArm64Test" }]`. The task paths are caller-selected for the project's Gradle configuration; each runs separately with `--console=plain`.

The generic `kmp-gradle` technology preset was removed because its `allTests` task is an aggregate and does not prove that every configured platform test ran. This step rejects `allTests`; name each target and select its actual Gradle test task. It does not infer platform coverage from task names or project declarations.

Each selected target is reported in workflow metadata `KMP_TEST_RESULTS`:

- `executed`: Gradle reported the selected task without a skipped/cached outcome.
- `skipped`: Gradle reported `UP-TO-DATE`, `FROM-CACHE`, `SKIPPED`, or `NO-SOURCE`; no test execution is claimed for this invocation.
- `unavailable`: Gradle explicitly reported the selected task was not registered. Other selected target tasks still run.
- `failed`: the command failed or Gradle reported the selected task as failed. Other selected targets still run so their status is retained.

If every selected task is unavailable, the step fails with `no-available-targets`. A registered target task that cannot run because a platform toolchain is missing is a failure, not unavailable. The result records exact task paths/arguments, exit codes, retained log paths, source fingerprint/stability, and aggregate outcome. The source tree must remain stable during execution.

Build/test tasks run project-controlled Gradle code and write to Gradle caches. The step prefers `gradlew` and otherwise uses installed `gradle`; the selected project must be trusted and callers must authorize local execution. See [Kotlin's multiplatform testing guide](https://kotlinlang.org/docs/multiplatform/multiplatform-run-tests.html) for the distinction between common and platform-specific tests.
