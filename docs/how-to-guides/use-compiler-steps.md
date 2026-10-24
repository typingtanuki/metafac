# Use compiler workflow steps

`compileProjectStep` describes a build without naming the compiler. Detection prefers Gradle files (`build.gradle` or `build.gradle.kts`), then `tsconfig.json`, then Java sources (`javac`). Pass `compiler` explicitly for a different choice. Results are normalized and stored as `compilerResult`.

TypeScript invokes `tsc --noEmit --project tsconfig.json` so verification does not write generated output. Gradle invokes the wrapper's `build` task via its wrapper JAR when available, or an installed `gradle` executable otherwise. Plain Java sources compile with `javac` into a temporary directory that is removed afterward; this mode is for sources without external dependencies. Use Gradle/Maven configuration for dependency-aware Java builds. The default timeout is one minute and the maximum is five minutes. Required executables must be installed and available on `PATH`.
