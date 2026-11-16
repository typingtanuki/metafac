# Maven lifecycle steps

`createMavenSteps(runtime?)` from `metafac/workflow/steps/code/maven` returns four caller-owned steps in order: Maven `build` (`compile` goal), `test`, `verify`, and `package`. Compose only the operations needed for the caller's workflow. See the [usage guide](../../how-to-guides/use-maven-steps.md).

Every step accepts `repositoryPath`, prefers `mvnw` or `mvnw.cmd` when present, and otherwise invokes system Maven. On Windows, `.cmd` scripts run through `ComSpec`; all operations use Maven batch mode. Each step appends `MavenCommandResult` to metadata key `MAVEN_COMMAND_RESULTS` and fails on a nonzero exit. The direct `runMavenCommand` operation returns a typed failure result for nonzero goals and throws for timeout or missing executables. Its timeout defaults to 300,000 ms and is bounded to 1,000–300,000 ms; full output is retained in a temporary log.

The operation does not invoke `clean`, infer modules/profiles, modify POM files, or supply arbitrary goals. `verify` runs Maven's lifecycle through verification (including integration-test goals configured by plugins); `package` stops at package. Maven wrappers, plugins, dependency resolution, and project goals execute/download project-controlled code and may write to the local repository/build directory. Review and authorize local execution before use.
