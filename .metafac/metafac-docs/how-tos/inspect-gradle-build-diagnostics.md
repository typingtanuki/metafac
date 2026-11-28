---

id: "inspect-gradle-build-diagnostics"
title: "Inspect Gradle lockfiles and build-cache configuration"
revision: 2
trailingNewlines: 1
description: "How-to for Inspect Gradle lockfiles and build-cache configuration; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Inspect Gradle lockfiles and build-cache configuration

The Rust API is `metafac::gradle_build_diagnostics::inspect_gradle_build_diagnostics(repository_path, runner)`, with `inspect_gradle_build_diagnostics_system(repository_path)` using the system command runner. It reports Git-visible lockfile drift and bounded static build-cache hints without invoking Gradle. The related `metafac::gradle_environment` and `metafac::gradle_dependency_verification` modules serve distinct purposes.

The file scan is repository-local, depth-limited to eight directories, and bounded to 256 Gradle build/settings/property/lock files, 1 MiB per build file, and 16 MiB total build-file content. `.git`, `.gradle`, `build`, `node_modules`, `out`, and `target` trees are skipped. `scan_complete: false` means some configuration or lockfile inventory may be missing; do not interpret absent hints as absence of configuration.

## Cache hints are not effective configuration

`build_cache.hints` reports source locations of statically recognizable lines such as `org.gradle.caching=true`, `buildCache {}`, remote-cache blocks, remote `push`, `allowUntrustedServer`, cache credentials blocks, and dependency-locking activation. These are hints, not a parsed or evaluated Gradle model. Dynamic Kotlin/Groovy logic, init scripts, Gradle user-home properties, command-line flags, included builds, plugins, and configuration outside the scan can change effective behavior. A missing hint does not prove caching is disabled; a detected credentials block does not establish that credentials are valid or appropriately scoped. Credential values and cache URLs are not returned.

The report always sets remote-cache `trust`, `writeAuthorization`, and `cacheHitCorrectness` to `not-assessed`. It never authorizes reads or writes. A successful cache hit is not evidence that the entry came from an authorized writer or that task inputs/outputs are complete; Gradle's build-cache correctness depends on correct task input/output declarations and cache trust policy. Inspect any detected `remote-cache-untrusted-tls-enabled` hint as a security concern. Gradle recommends that trusted CI populate a shared remote cache while developer builds are read-only; choose and enforce that policy in the build and host authorization layer.

See Gradle's [build cache guide](https://docs.gradle.org/current/userguide/build_cache.html) and [dependency locking guide](https://docs.gradle.org/current/userguide/dependency_locking.html). This inspection complements, but does not replace, [Gradle environment inspection](inspect-gradle-environment.md) and [strict dependency verification](use-gradle-dependency-verification.md).
