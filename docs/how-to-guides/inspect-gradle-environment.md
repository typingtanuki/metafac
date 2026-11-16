# Inspect Gradle wrapper and JVM requirements

`inspectGradleEnvironment(projectPath, options?)` reports the repository's Gradle Wrapper configuration, system-installed Gradle and Java versions, and statically recognizable Java toolchains:

```ts
import { inspectGradleEnvironment } from "metafac/integrations/gradle-environment";

const report = await inspectGradleEnvironment(projectPath);
console.log(report.wrapper, report.host, report.toolchains);
```

This is a read-only inspection. It reads `gradle/wrapper/gradle-wrapper.properties`, fingerprints `gradle-wrapper.jar`, scans bounded Gradle build/settings/property files, and runs only the host `java --version` and installed `gradle --version` commands. It never invokes `gradlew` or evaluates project build scripts. The optional `run` callback lets a host supply and constrain those two host-version queries; it receives the project directory, a five-second timeout, and a 64 KiB output limit. On Windows, the system Gradle query uses `ComSpec` to run the fixed `gradle --version` command.

`wrapper.distributionChecksumStatus` describes only whether the configured `distributionSha256Sum` is missing, malformed, or a 64-hex-character value. It does not validate the value against the downloaded distribution or establish that the value came from an independent trusted source. `wrapperJarSha256` is a local fingerprint, not a comparison with a trusted release checksum. Wrapper `trust` is always `unverified`; a pinned version or configured checksum is not a trust decision. Verify the distribution checksum and Wrapper JAR against Gradle's independently published [release checksums](https://gradle.org/release-checksums/) before executing a wrapper from an unfamiliar checkout. See Gradle's [build-tool security guide](https://docs.gradle.org/current/userguide/securing_build_tool.html) and [Wrapper basics](https://docs.gradle.org/current/userguide/gradle_wrapper_basics.html).

Toolchain declarations are discovered by static patterns in build scripts; dynamic configuration, included builds outside the repository, and files beyond the scan limits may be missed. `versionsNotReportedByPathJava` compares requests only with the one version reported by `java --version`; it is not an inventory of all locally installed JDKs. `provisioningAssessment` is a hint, not proof that Gradle can provision a matching toolchain. Provisioning requires a configured toolchain download repository/resolver and may download a JDK when a build runs. See [Gradle toolchains](https://docs.gradle.org/current/userguide/toolchains.html).

The report may contain a sanitized distribution URL and local project path. Do not use it as an approval signal or as a substitute for reviewing the Wrapper scripts, JAR, build logic, init scripts, plugins, or host's Gradle installation.
