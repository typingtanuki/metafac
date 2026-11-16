# Build KMP Apple frameworks and package for SwiftPM

**Use this guide when:** a Kotlin Multiplatform project explicitly builds a macOS/iOS/tvOS/watchOS framework or XCFramework, records its architecture slices and digests, or creates a separate SwiftPM binary package.

```ts
import {
  createKmpAppleFrameworkBuildStep,
  createKmpAppleSwiftPmPackageStep,
} from "metafac/workflow/steps/code/kmp-apple";

const buildFramework = createKmpAppleFrameworkBuildStep([
  {
    target: "Shared Release XCFramework",
    task: ":shared:assembleSharedReleaseXCFramework",
    artifactPath: "shared/build/XCFrameworks/release/Shared.xcframework",
    kind: "xcframework",
  },
]);

// Compose this as a separate caller-owned workflow step after the build step.
// Create `dist/swift-package` inside the repository before running this step.
const packageForSwiftPm = createKmpAppleSwiftPmPackageStep({
  xcframeworkPath: "shared/build/XCFrameworks/release/Shared.xcframework",
  outputDirectory: "dist/swift-package",
  archiveName: "Shared.xcframework.zip",
  packageName: "SharedPackage",
  targetName: "Shared",
  archiveUrl: "https://downloads.example.org/Shared.xcframework.zip",
});
```

Select the Gradle tasks and artifact paths from the project's own Kotlin DSL. An XCFramework task can include multiple Apple platform/architecture slices; the step reads those slices from the artifact's `Info.plist` and hashes each library. For a standalone `.framework`, pass `kind: "framework"`; its target label identifies the selected Gradle target and `xcrun lipo` reports its actual architectures. Task names are not guessed from KMP target declarations.

Run only on macOS with Xcode Command Line Tools, `xcodebuild`, and Swift installed. The step executes selected Gradle tasks, so project build scripts and plugins run locally. It uses a bounded timeout and keeps command logs. A build is accepted only when the selected task succeeds, the requested artifact and its slice metadata are readable, and the repository fingerprint is unchanged. Add output directories to `.gitignore` or intentionally review the generated content.
The repository must be a Git checkout with a `HEAD` commit for build source-stability evidence.

The SwiftPM step is not part of the Gradle build step. It takes an existing XCFramework, creates a new ZIP and `Package.swift` under an existing repository directory, computes the checksum using SwiftPM, and parses the generated manifest with `swift package dump-package`. `archiveUrl` must be the final direct HTTPS URL where that exact ZIP will be hosted. This step does not upload or publish the archive or manifest. It refuses existing output paths; if validation fails after archive creation, the ZIP remains for inspection or cleanup. Review it before publishing.

The workflow result keys are `KMP_APPLE_FRAMEWORK_RESULTS` and `KMP_SWIFTPM_PACKAGE_RESULTS`. Build records contain selected task arguments, artifact and per-slice SHA-256 values, slice identifiers/platforms/architectures, and source-stability evidence. Package records bind the source XCFramework digest to archive creation and contain the ZIP SHA-256, SwiftPM checksum, manifest SHA-256, output paths, and slice inventory.

See the [step contract](../reference/steps/kmp-apple.md), [Kotlin Native binaries](https://kotlinlang.org/docs/multiplatform/multiplatform-build-native-binaries.html), and [SwiftPM export](https://kotlinlang.org/docs/multiplatform/multiplatform-spm-export.html) documentation.
