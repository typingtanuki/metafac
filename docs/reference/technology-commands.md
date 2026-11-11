# Technology build/test commands

## Direct command utilities

`technologyCommandFactories(technology)` returns explicit command specifications; each `create(repositoryPath)` resolves the executable and argument array for that project. `runTechnologyCommand(file, args, cwd, runtime?)` returns the exit status, bounded tail, and retained log path/line count; its default runner streams output to a temporary file and prints only the path and status. Both functions are directly callable without a workflow runner.

| Technology | Commands |
| --- | --- |
| `java-gradle` | Gradle `build`, then `test`. |
| `pnpm` / `npm` | The matching package manager's `build` and `test` scripts. |
| `jest` | Jest through `npm exec --offline --`. |
| `kotlin-gradle` | Gradle `build`, then `test`. |
| `kmp-gradle` | Gradle `build`, then `allTests`. |

`createGradleStep(action, runtime?, labels?)` in the same workflow adapter module creates a caller-owned step for any Gradle task, for example `createGradleStep(":app:assembleDebug")`. It prefers the project wrapper (`gradlew` or `gradlew.bat`) and falls back to the installed `gradle` executable. The action is treated as one task name and restricted to letters, digits, `_`, `.`, `:`, and `-`; this prevents shell metacharacters from entering Windows batch invocation.

## Workflow adapter

`createTechnologySteps(technology, runtime?)` in `src/workflow/steps/code/technology-commands.ts` returns caller-owned steps that call the direct command utilities. Gradle build and test entries are composed through `createGradleStep`; other technologies retain their explicit command factories. It does not autodetect a project or select/register a workflow. Returned steps use `FactoryOptions.repositoryPath`, store a successful source fingerprint as `VALIDATED_SOURCE`, and throw on non-zero exit, timeout, or missing executable. Command output is retained in a temporary log; steps keep console output to the log path/status and include bounded diagnostics plus that path on failure.

The adapters use a five-minute timeout. Install the selected package manager, Gradle toolchain, project scripts, or Jest dependency in the target repository first. Project scripts and build plugins are executable code and may have side effects; review them before composing these steps.

Direct operations and runtime types: [`src/integrations/technology-commands.ts`](../../src/integrations/technology-commands.ts). Workflow step factory: [`src/workflow/steps/code/technology-commands.ts`](../../src/workflow/steps/code/technology-commands.ts).
