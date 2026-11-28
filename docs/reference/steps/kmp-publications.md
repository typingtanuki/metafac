---

id: "kmp-publications"
title: "Kotlin Multiplatform Maven publication operations"
revision: 2
trailingNewlines: 0
---

# Kotlin Multiplatform Maven publication operations

There is no Rust workflow-step adapter or packaged publication workflow. Rust exposes planning and publication as direct operations in [`kmp_publications`](../../../rust/src/kmp_publications.rs). Planning performs a Gradle dry run and is not proof that publication will succeed; publication requires caller-supplied destination authorization and secret access. Gradle configuration and plugins execute locally and may have side effects.

Publication can produce an uncertain remote outcome on timeout or command failure. Inspect remote state before a separately authorized retry. See the [usage guide](../../how-tos/publish-kmp-maven.md), [Kotlin publication documentation](https://kotlinlang.org/docs/multiplatform-publish-lib.html), and [Gradle Maven publishing](https://docs.gradle.org/current/userguide/publishing_maven.html).
