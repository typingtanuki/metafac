# Technology build/test command factory

## Behavior

`createTechnologySteps(technology, runtime?)` returns caller-owned workflow steps for explicit build and test commands. It does not autodetect a project, select a workflow, or register the commands as lifecycle steps. Choose the factory only when a caller needs these particular commands; use the direct compiler/test utilities when a standalone operation is more useful.

| Technology | Commands |
| --- | --- |
| `java-gradle` | Gradle `build`, then `test`. |
| `pnpm` / `npm` | The matching package manager's `build` and `test` scripts. |
| `jest` | Jest through `npm exec --offline --`. |
| `kotlin-gradle` | Gradle `build`, then `test`. |
| `kmp-gradle` | Gradle `build`, then `allTests`. |

## Requirements and parameters

Pass one of `java-gradle`, `pnpm`, `npm`, `jest`, `kotlin-gradle`, or `kmp-gradle`. The returned steps use `FactoryOptions.repositoryPath`. Install the selected package manager, Gradle toolchain, project scripts, or Jest dependency in the target repository first. `runtime.run(file, args, cwd)` can be injected for tests.

Commands run locally with a five-minute timeout. A non-zero exit, timeout, or missing executable fails the step; a successful command records the source fingerprint as `VALIDATED_SOURCE`. Project scripts and build plugins are executable code and may have side effects; review them before composing these steps.

Implementation: [`src/integrations/technology-commands.ts`](../../src/integrations/technology-commands.ts). These are steps returned by an integration factory, not declarations under `src/workflow/steps/`.
