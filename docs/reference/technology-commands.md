# Technology build/test commands

## Direct command utilities

`technologyCommandFactories(technology)` returns explicit command specifications; each `create(repositoryPath)` resolves the executable and argument array for that project. `runTechnologyCommand(file, args, cwd, runtime?)` runs one specification and returns `{ exitCode, stdout?, stderr? }`. Both functions are directly callable without a workflow runner. The caller owns presentation and mapping `exitCode` to its CLI's exit status.

| Technology | Commands |
| --- | --- |
| `java-gradle` | Gradle `build`, then `test`. |
| `pnpm` / `npm` | The matching package manager's `build` and `test` scripts. |
| `jest` | Jest through `npm exec --offline --`. |
| `kotlin-gradle` | Gradle `build`, then `test`. |
| `kmp-gradle` | Gradle `build`, then `allTests`. |

## Workflow adapter

`createTechnologySteps(technology, runtime?)` in `src/workflow/steps/code/technology-commands.ts` returns caller-owned steps that call the direct command utilities. It does not autodetect a project or select/register a workflow. Returned steps use `FactoryOptions.repositoryPath`, store a successful source fingerprint as `VALIDATED_SOURCE`, and throw on non-zero exit, timeout, or missing executable.

The adapter uses a five-minute timeout. Install the selected package manager, Gradle toolchain, project scripts, or Jest dependency in the target repository first. Project scripts and build plugins are executable code and may have side effects; review them before composing these steps.

Direct operations and runtime types: [`src/integrations/technology-commands.ts`](../../src/integrations/technology-commands.ts). Workflow step factory: [`src/workflow/steps/code/technology-commands.ts`](../../src/workflow/steps/code/technology-commands.ts).
