---

id: "dotnet"
title: ".NET command operations"
revision: 1
trailingNewlines: 1
---

# .NET command operations

The former TypeScript `createDotnetSteps` adapter is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes command construction and execution through [`dotnet_commands`](../../../rust/src/dotnet_commands.rs). This module does not provide the former combined build/test/format workflow. Callers select and sequence operations themselves.

The .NET SDK and selected project/solution determine the command behavior. Build and test may restore packages and execute project-controlled MSBuild targets, analyzers, and test code; callers must authorize local execution. See the [Rust library API](../library-api.md) and [capability index](../capabilities.md) for current module boundaries.
