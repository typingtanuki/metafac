# Run Maven lifecycle operations

`runMavenCommand({ projectPath, operation, timeoutMs? }, runtime?)` from `metafac/integrations/maven-commands` runs one explicit Maven lifecycle operation. `operation` is `build`, `test`, `verify`, or `package`; these map to Maven goals `compile`, `test`, `verify`, and `package`. `createMavenSteps(runtime?)` from `metafac/workflow/steps/code/maven` returns four caller-composable workflow steps in that order and records results under `MAVEN_COMMAND_RESULTS`.

```ts
import { runMavenCommand } from "metafac/integrations/maven-commands";

const result = await runMavenCommand({
  projectPath: process.cwd(),
  operation: "verify",
  timeoutMs: 300_000,
});
if (!result.passed) throw new Error(result.summary);
```

The operation uses `mvnw` (`mvnw.cmd` on Windows) when the wrapper script exists in `projectPath`; otherwise it uses system Maven (`mvn`/`mvn.cmd`). Commands run in batch mode with the project directory as the working directory. Maven output is retained in a temporary log and returned with a concise summary. The timeout defaults to five minutes and is limited to 1 second–five minutes. Nonzero goals return `passed: false`; timeout and missing executable errors throw.

`build` runs `compile`, not `package`. `package` creates the configured artifact but does not run the later `verify` phase; `verify` executes the configured lifecycle through integration tests and verification checks. No operation runs `clean`, changes Maven project configuration, or chooses modules/profiles. Use the Maven project path for the desired module and configure additional Maven options in the project rather than passing arbitrary command strings.

Maven wrappers and build plugins execute project-controlled code and may download distributions, dependencies, or plugins. Review the project, `maven-wrapper.properties`, and wrapper JAR before execution. Maven must be installed when no wrapper is present; Java must be available in either case. See the [Maven Wrapper guide](https://maven.apache.org/wrapper/) and the [Maven lifecycle reference](https://maven.apache.org/guides/introduction/introduction-to-the-lifecycle.html).
