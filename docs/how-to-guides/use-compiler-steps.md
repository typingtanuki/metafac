# Use compiler workflow steps

**Use this guide when:** composing a standalone compiler integration step without hard-coding one compiler into the graph.

## Select and run

`runCompiler(options, runtime?)` is the directly callable operation; it detects a supported build tool or uses the explicit `compiler` option and returns a normalized result. The workflow adapter `compileProjectStep` stores that result as `compilerResult`.

Detection prefers Gradle files (`build.gradle` or `build.gradle.kts`), then `tsconfig.json`, then Java sources. Gradle runs the wrapper's `build` task via its wrapper JAR when available, or an installed `gradle` executable otherwise. TypeScript runs `tsc --noEmit --project tsconfig.json`, so it does not write generated output. Plain Java sources compile with `javac` into a temporary directory that is removed afterward.

Compiler commands stream combined output to a retained temporary log instead of buffering up to a fixed output limit. `runCompiler` returns `outputFile` and `lineCount`; its summary remains concise and includes the log path. The workflow adapter prints the path/status, and failure diagnostics are bounded and sanitized. Inspect the log only when more detail is needed.

For workflow composition, import `compileProjectStep` from `metafac/workflow/steps/code/compilers`. Standalone callers can invoke `runCompiler` without creating a graph.
The workflow adapter requires a Git repository with a HEAD commit and rejects results when Git-addable source changes during compilation. The direct integration does not perform this comparison.

## Before using it

- Use Gradle or Maven configuration for Java projects with external dependencies. Bare `javac` is only for standalone sources.
- Install required tools and make them available on `PATH`.
- The default timeout is one minute; the maximum is five minutes.
- Treat a failed result as a gate condition if the workflow must not proceed to commit or deployment.

Missing tools, unsupported configurations, and timeouts fail explicitly; they are not reported as successful builds. For workflow composition, see [add a workflow step](add-a-workflow-step.md) and [compose workflows](compose-workflows.md).
