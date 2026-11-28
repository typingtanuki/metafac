---

id: "technology-commands"
title: "Technology build/test commands"
revision: 2
trailingNewlines: 1
description: "Reference for Technology build/test commands and its current contract, requirements, and limits."
quadrant: reference
---

# Technology build/test commands

`metafac::technology_commands` exposes explicit command factories and bounded execution. `technology_command_factories(Technology)` returns the commands for a selected technology, `create_technology_command` resolves a command specification for a repository, and `run_technology_command` executes an explicit file/argument array through the supplied command runner.

| Technology | Commands |
| --- | --- |
| `JavaGradle` | Gradle `build`, then `test`. |
| `KotlinGradle` | Gradle `build`, then `test`. |
| `Pnpm` / `Npm` | The matching package manager's `build` and `test` scripts. |
| `Jest` | Jest through `npm exec --offline -- --runInBand`. |

Gradle task names are restricted to letters, digits, `_`, `.`, `:`, and `-`. Gradle wrapper scripts are preferred when present; otherwise the installed Gradle executable is used. Command output is retained by the command-output layer with bounded diagnostics. Package scripts and build plugins execute repository-controlled code; review their effects and authorize execution in the host.

The Rust crate does not provide `createTechnologySteps`, `createGradleStep`, or TypeScript step-adapter package paths. For workflow composition, call an operation from a caller-owned `WorkflowAction`, or make its result available to a caller-owned `WorkflowCheck`; the graph and policy remain the application's responsibility.

Related Rust operations have focused modules: [KMP Android](../../rust/src/kmp_android.rs), [KMP Apple](../../rust/src/kmp_apple.rs), [Gradle tests](../../rust/src/gradle_tests.rs), and [technology commands](../../rust/src/technology_commands.rs). These modules expose their own operation contracts; they do not install step adapters or register a default workflow.
