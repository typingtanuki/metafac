# Kotlin Multiplatform Apple artifact steps

`createKmpAppleFrameworkBuildStep(targets, runtime?)` and `createKmpAppleSwiftPmPackageStep(options, runtime?)` are exported from `metafac/workflow/steps/code/kmp-apple`. The direct integrations are `buildKmpAppleFrameworks(options, runtime?)` and `packageKmpAppleFrameworkForSwiftPm(options, runtime?)` from `metafac/integrations/kmp-apple`.

Both operations require macOS with Xcode Command Line Tools; the build step verifies `xcodebuild` and Swift, and verifies `xcrun lipo` when a standalone `.framework` is selected. They fail on other hosts before invoking tools. Gradle task paths and expected artifact paths are explicit; tasks run sequentially through `gradlew` when present, otherwise installed Gradle. No task or output path is inferred.

For each build target pass `{ target, task, artifactPath, kind }`, where `kind` is `framework` or `xcframework`. Artifact paths must be repository-relative and resolve inside the repository. XCFramework slices come from its `Info.plist` and include identifier, platform, optional variant, architectures, library path, and per-slice SHA-256. A standalone framework reports the caller's target label, architectures read with `xcrun lipo -archs`, and the framework executable digest. Each result also includes the complete artifact SHA-256, Gradle arguments/log path, and source fingerprint/stability. Builds fail if a task fails, an artifact or slice is malformed/missing, a required Apple tool is absent, or the source tree changes.

The repository must be a Git checkout with a `HEAD` commit because build results are bound to a working-tree fingerprint.

SwiftPM packaging is an independent operation over an existing XCFramework. Supply `xcframeworkPath`, an existing repository-contained `outputDirectory`, a new `.zip` `archiveName`, `packageName`, `targetName`, and the direct HTTPS `archiveUrl` where the archive will be hosted. The operation creates a ZIP with `ditto`, obtains the SwiftPM checksum with `swift package compute-checksum`, writes a binary-target `Package.swift`, and validates it with `swift package dump-package`. It refuses to overwrite the archive or manifest. It does not upload, sign, tag, or publish either file; a failure after archive creation can leave the ZIP in place. The result includes ZIP and manifest hashes, SwiftPM checksum, and XCFramework slice inventory.
The package result also reports the source XCFramework digest and rejects source changes detected during archive creation.

Both steps run project-controlled Gradle configuration or Swift package manifest code locally. Review the repository and authorize local execution/output creation before running them. Keep generated build/package outputs ignored or intentionally versioned. The package manifest's HTTPS URL must resolve to the exact ZIP whose checksum is reported.

See the [usage guide](../../how-to-guides/use-kmp-apple-frameworks.md), [Kotlin Native binary documentation](https://kotlinlang.org/docs/multiplatform/multiplatform-build-native-binaries.html), and [Kotlin SwiftPM export guide](https://kotlinlang.org/docs/multiplatform/multiplatform-spm-export.html).
