# Use the Gradle test step

`runGradleTests(options)` runs the project's Gradle `test` task through `gradlew` when present, otherwise through `gradle`. It captures combined stdout and stderr in a temporary output file, prints only the last 30 lines by default, and prints the full file path, line count, and exit code. Set `tailLines` to show a different number of lines.

```ts
import { runGradleTests } from "metafac/integrations/gradle-tests";

const result = await runGradleTests({ projectPath: process.cwd(), tailLines: 20 });
if (result.exitCode !== 0) throw new Error(`Gradle tests failed; full output: ${result.outputFile}`);
```

The `runGradleTestsStep` workflow adapter uses the same operation and fails the step on a nonzero exit. Import it from `metafac/workflow/steps/code/gradle-tests` and compose it into a caller-owned workflow. The temporary log is retained after the command so agents can inspect full diagnostics without adding them to the conversation context.
The workflow adapter requires a Git repository with a HEAD commit. It compares Git-addable source fingerprints before and after the test and fails if source changes during execution; the direct integration does not perform this comparison.

This executes project-controlled Gradle build logic and tests locally. Review the repository before running it; the step requires a Gradle wrapper or `gradle` on `PATH`. Command output is untrusted and may contain sensitive data; inspect the retained file accordingly.
