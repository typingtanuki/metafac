# Add a static-analysis workflow step

**Use this guide when:** composing a feature workflow that should run an explicit static analyzer after development or tests.

## Add the step

`runStaticAnalysis(repositoryPath, command, runtime?)` is the directly callable operation and returns a normalized result. `createStaticAnalysisStep` in `metafac/workflow/steps/code/static-analysis` is a thin adapter that stores the result in `STATIC_ANALYSIS_RESULT` and gates on non-zero exit. It accepts a display name, executable, argument array, optional timeout, and optional runtime adapter. The default timeout is two minutes; allowed values are 1 second through 5 minutes.

Analyzer output is streamed to a retained temporary log. `runStaticAnalysis` returns the log path and line count with its normalized result; workflow failures include only bounded, sanitized diagnostics and the log path.

```ts
import { createStaticAnalysisStep } from "metafac/workflow/steps/code/static-analysis";

const analysis = createStaticAnalysisStep({
  name: "ESLint",
  file: "node",
  args: ["node_modules/eslint/bin/eslint.js", "."],
});
```

Pass the step in a composed workflow's `steps` list and set its `next` edge to the appropriate next step. This step runs only when a caller explicitly includes it. Treat the executable and argument list as trusted workflow configuration; they are passed as separate arguments, not shell text.

## Technology examples

[`examples/static-analysis-technology-examples.ts`](../../examples/static-analysis-technology-examples.ts) exports one example step configuration for each supported workflow:

| Technology | Example analyzer command | Prerequisites |
| --- | --- | --- |
| Java Gradle | Gradle wrapper `checkstyleMain` task | Gradle wrapper and configured Checkstyle plugin/task |
| pnpm | ESLint CLI through Node | ESLint installed in `node_modules` |
| npm | ESLint CLI through Node | ESLint installed in `node_modules` |
| Jest | ESLint CLI over `test` | ESLint installed in `node_modules` |
| Kotlin Gradle | Gradle wrapper `detekt` task | Detekt Gradle plugin and task |
| KMP Gradle | Gradle wrapper `detektAll` task | Detekt multiplatform plugin/task |

These are illustrative configurations, not dependencies installed or analyzer plugins applied by the factory. Adjust the task name and arguments to match the target project's analyzer setup. For other categories of static analysis, configure the executable and arguments explicitly.

## Verify behavior

Inject `StaticAnalysisRuntime.run` in tests to assert the executable, arguments, working directory, and timeout without launching a tool. Cover zero exit, non-zero exit, missing executable, and invalid configuration. [`test/static-analysis.test.ts`](../../test/static-analysis.test.ts) exercises the shared step and all six example configurations.
