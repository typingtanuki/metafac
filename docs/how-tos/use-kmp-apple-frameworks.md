---

id: "use-kmp-apple-frameworks"
title: "Build KMP Apple frameworks and package for SwiftPM"
revision: 2
trailingNewlines: 1
description: "How-to for Build KMP Apple frameworks and package for SwiftPM; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Build KMP Apple frameworks and package for SwiftPM

The Rust crate exposes Apple framework operations through `metafac::kmp_apple`. Provide explicit `KmpAppleFrameworkTarget` entries naming the Gradle task, artifact path, and `Framework` or `Xcframework` kind; task names are not inferred from KMP target declarations. The build operation runs selected Gradle tasks, inspects artifact slices and hashes, and records source-stability evidence.

Build only on macOS with Xcode Command Line Tools, `xcodebuild`, and Swift installed. Gradle executes project-controlled build logic locally, and the repository must be a Git checkout with a `HEAD` commit. Review the project and generated output before use.

The module also exposes `create_kmp_swift_pm_package` for packaging an existing XCFramework. It writes a ZIP and `Package.swift` under a selected repository directory and checks the SwiftPM checksum and manifest. `archive_url` must be the final direct HTTPS URL for that exact archive; this operation does not upload or publish files. It refuses existing output paths, but the archive can remain if later validation fails.

The Rust crate does not provide the removed workflow-step adapters. Invoke these module operations from caller-owned workflow code and sequence packaging after the framework build. See [Kotlin Native binaries](https://kotlinlang.org/docs/multiplatform/multiplatform-build-native-binaries.html) and [SwiftPM export](https://kotlinlang.org/docs/multiplatform/multiplatform-spm-export.html).
