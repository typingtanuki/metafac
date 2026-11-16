# Run Kotlin static analysis with structured findings

Use `runKotlinAnalysis` when a Kotlin or Kotlin Multiplatform project has an explicitly configured Detekt task, ktlint Gradle task, or another Gradle analysis task:

```ts
import { runKotlinAnalysis } from "metafac/integrations/kotlin-analysis";

const result = await runKotlinAnalysis({
  projectPath,
  tool: "detekt",
  task: "detektAll",
  reportPath: "build/reports/detekt/detekt.sarif",
  reportFormat: "sarif",
});

if (result.failure) {
  console.error(result.failure.category, result.failure.code, result.findings);
}
```

`tool: "detekt"` defaults to task `detekt` and classifies findings as `analysis`. `tool: "ktlint"` defaults to the non-formatting `ktlintCheck` task and classifies findings as `style`. Supply `task` to select a module-specific or KMP task such as `:shared:detektAll`. For `tool: "gradle-task"`, provide both an explicit task and `category: "style" | "analysis"`.

Every invocation requires an explicit `reportPath` inside the project and `reportFormat` (`sarif` or `checkstyle-xml`). Configure Detekt or ktlint to emit that report; the integration does not guess plugin-specific report paths. Detekt Gradle reports commonly use `build/reports/detekt/detekt.sarif` or `.xml`. The ktlint Gradle plugin report directory defaults to `build/reports/ktlint`; configure its Checkstyle or SARIF reporter and select the generated report path. See [Detekt Gradle tasks and reports](https://detekt.dev/docs/1.23.8/gettingstarted/gradle), [Detekt report formats](https://detekt.dev/docs/1.23.8/introduction/reporting), and [ktlint Gradle tasks and reporters](https://github.com/JLLeitschuh/ktlint-gradle#tasks-added).

`failure.category` distinguishes `style`, `analysis`, and `execution` failures. A style/analysis failure includes machine-readable findings even when a plugin is configured to exit successfully despite findings. Execution failures cover launch/timeout problems, missing or invalid reports, stale reports after a failed task, and task failures with no reported findings. The result includes the process exit code, report path, exact finding count, up to 1,000 finding details, and an omitted-details count. Findings include rule, severity, file, line, column, and message when available. Reports are limited to 32 MiB; XML rejects DTDs and excessive nesting.

The task runs through the project Gradle Wrapper when present; otherwise it uses system Gradle. Gradle evaluates project-controlled build logic, plugins, init scripts, and task code. `ktlintCheck` is a check-only default. A caller-selected `gradle-task` can perform arbitrary side effects; authorize and review it before execution. Output is retained in a temporary log and summaries include the log reference.
