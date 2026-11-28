---

id: "maven"
title: "Maven command operations"
revision: 2
trailingNewlines: 0
---

# Maven command operations

The former TypeScript `createMavenSteps` composition is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes a direct command API in [`maven_commands`](../../../rust/src/maven_commands.rs), not a caller-composable four-step build/test/verify/package sequence. The caller selects goals and sequencing. See the [Maven usage guide](../../how-tos/use-maven-steps.md).

Maven wrappers, plugins, dependency resolution, and project goals execute or download project-controlled code and may write to the local repository/build directory. Review and authorize local execution before use.
