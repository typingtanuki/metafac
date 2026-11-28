---

id: "kmp-target-tests"
title: "Kotlin Multiplatform target testing"
revision: 1
trailingNewlines: 1
---

# Kotlin Multiplatform target testing

The former TypeScript `createKmpTestSteps` adapter and its per-target prerequisite/result workflow are not part of the Rust crate. There is no packaged KMP test-step catalog or target-aware test composition. Rust exposes generic technology-command helpers in [`technology_commands`](../../../rust/src/technology_commands.rs), but does not infer KMP target coverage or provide the former unavailable/skipped semantics. Callers must select explicit Gradle test tasks and interpret their results.

Gradle configuration and plugins execute project-controlled code and write to caches. Callers must authorize local execution and choose task scope deliberately. See [Kotlin's multiplatform testing guide](https://kotlinlang.org/docs/multiplatform/multiplatform-run-tests.html) for common versus platform-specific tests.
