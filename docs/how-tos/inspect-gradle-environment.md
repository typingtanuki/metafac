---

id: "inspect-gradle-environment"
title: "Inspect Gradle wrapper and JVM requirements"
revision: 2
trailingNewlines: 1
description: "How-to for Inspect Gradle wrapper and JVM requirements; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Inspect Gradle wrapper and JVM requirements

The Rust crate exposes Gradle environment inspection through `metafac::gradle_environment::inspect_gradle_environment` (with an injectable captured-command runner) and `inspect_gradle_environment_current` for the system runner. The report covers wrapper configuration, host Java/Gradle versions, and statically recognizable Java toolchains.

This is read-only inspection. It reads `gradle/wrapper/gradle-wrapper.properties`, fingerprints `gradle-wrapper.jar`, scans bounded Gradle build/settings/property files, and queries only host `java --version` and installed `gradle --version`. It never invokes `gradlew` or evaluates project build scripts. The injectable runner is for those host-version queries; it receives bounded time and output limits.

`distribution_checksum_status` describes whether `distributionSha256Sum` is missing, malformed, or a 64-hex-character value; it does not validate the value against a downloaded distribution or establish independent trust. `wrapper_jar_sha256` is a local fingerprint, not a comparison with a trusted release checksum. Wrapper trust remains unverified. Verify the distribution and Wrapper JAR against Gradle's independently published [release checksums](https://gradle.org/release-checksums/) before executing a wrapper from an unfamiliar checkout. See Gradle's [build-tool security guide](https://docs.gradle.org/current/userguide/securing_build_tool.html) and [Wrapper basics](https://docs.gradle.org/current/userguide/gradle_wrapper_basics.html).

Toolchain declarations are found by static patterns; dynamic configuration, included builds outside the repository, and files beyond scan limits may be missed. Reported-Java comparisons use only the version from `java --version`, not all installed JDKs. Provisioning assessment is a hint, not proof that Gradle can provision a matching toolchain; provisioning requires a configured download repository/resolver and may download a JDK when a build runs. See [Gradle toolchains](https://docs.gradle.org/current/userguide/toolchains.html).

The report may contain a sanitized distribution URL and local project path. Do not use it as an approval signal or substitute for reviewing Wrapper scripts, JAR, build logic, init scripts, plugins, or the host Gradle installation.
