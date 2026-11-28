---

id: "use-maven-steps"
title: "Run Maven lifecycle operations"
revision: 2
trailingNewlines: 1
description: "How-to for Run Maven lifecycle operations; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run Maven lifecycle operations

`metafac::maven_commands::run_maven_command` runs one explicit Maven lifecycle operation using `MavenCommandOptions` and a `CommandRunner`. `MavenOperation` is `Build`, `Test`, `Verify`, or `Package`, mapping to goals `compile`, `test`, `verify`, and `package`. `run_maven_command_with_system_runner` uses the system runner.

The operation uses `mvnw` (`mvnw.cmd` on Windows) when the wrapper script exists in `project_path`; otherwise it uses system Maven. Commands run in batch mode with the project directory as the working directory. Output is retained in a temporary log. The timeout defaults to five minutes and is limited to 1 second–five minutes. Nonzero goals return `passed: false`; timeout and missing executable errors are returned as errors.

`Build` runs `compile`, not `package`. `Package` creates the configured artifact but does not run the later `verify` phase; `Verify` executes the configured lifecycle through integration tests and verification checks. No operation runs `clean`, changes Maven configuration, or chooses modules/profiles. Choose the project path for the desired module and configure additional Maven options in the project rather than passing arbitrary command strings.

Maven wrappers and build plugins execute project-controlled code and may download distributions, dependencies, or plugins. Review the project, `maven-wrapper.properties`, and wrapper JAR before execution. The Rust crate does not provide the former workflow-step adapters; compose the operation in caller-owned workflow code.

See the [Maven Wrapper guide](https://maven.apache.org/wrapper/) and the [Maven lifecycle reference](https://maven.apache.org/guides/introduction/introduction-to-the-lifecycle.html).
