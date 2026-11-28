---

id: "kmp-apple"
title: "Kotlin Multiplatform Apple artifact operations"
revision: 2
trailingNewlines: 0
---

# Kotlin Multiplatform Apple artifact operations

The former TypeScript workflow-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes direct framework build and SwiftPM packaging operations in [`kmp_apple`](../../../rust/src/kmp_apple.rs). The caller chooses and invokes each operation; the package does not provide a workflow composition.

These operations require macOS/Xcode tooling and may execute project-controlled Gradle or Swift package code, create local artifacts, and invoke Apple tools. Callers must authorize local execution and output creation. See the [usage guide](../../how-tos/use-kmp-apple-frameworks.md), [Kotlin Native binary documentation](https://kotlinlang.org/docs/multiplatform/multiplatform-build-native-binaries.html), and [SwiftPM export guide](https://kotlinlang.org/docs/multiplatform/multiplatform-spm-export.html).
