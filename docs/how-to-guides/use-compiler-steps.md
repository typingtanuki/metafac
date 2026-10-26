# Use compiler workflow steps

**Use this guide when:** composing a standalone compiler integration step without hard-coding one compiler into the graph.

## Select and run

`compileProjectStep` detects a supported build tool from the target repository, or you can pass `compiler` explicitly. Supported tools are `gradle`, `tsc`, and `javac`; results are normalized and stored as `compilerResult`.

Detection prefers Gradle files (`build.gradle` or `build.gradle.kts`), then `tsconfig.json`, then Java sources. Gradle runs the wrapper's `build` task via its wrapper JAR when available, or an installed `gradle` executable otherwise. TypeScript runs `tsc --noEmit --project tsconfig.json`, so it does not write generated output. Plain Java sources compile with `javac` into a temporary directory that is removed afterward.

This is a reusable integration. The registered feature workflows currently run only their explicitly named technology commands; they do not automatically invoke this compiler step.

## Before using it

- Use Gradle or Maven configuration for Java projects with external dependencies. Bare `javac` is only for standalone sources.
- Install required tools and make them available on `PATH`.
- The default timeout is one minute; the maximum is five minutes.
- Treat a failed result as a gate condition if the workflow must not proceed to commit or deployment.

Missing tools, unsupported configurations, and timeouts fail explicitly; they are not reported as successful builds. For workflow composition, see [add a workflow step](add-a-workflow-step.md) and [compose workflows](compose-workflows.md).
