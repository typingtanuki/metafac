# Technology build/test commands

## Direct command utilities

`technologyCommandFactories(technology)` returns explicit command specifications; each `create(repositoryPath)` resolves the executable and argument array for that project. `runTechnologyCommand(file, args, cwd, runtime?)` returns the exit status, bounded tail, and retained log path/line count; its default runner streams output to a temporary file and prints only the path and status. Both functions are directly callable without a workflow runner.

| Technology | Commands |
| --- | --- |
| `java-gradle` | Gradle `build`, then `test`. |
| `pnpm` / `npm` | The matching package manager's `build` and `test` scripts. |
| `jest` | Jest through `npm exec --offline --`. |
| `kotlin-gradle` | Gradle `build`, then `test`. |

For Kotlin Multiplatform projects, compose `createGradleStep("build")` with the explicit target-aware `createKmpTestSteps(...)` step; the generic technology factory does not run `allTests`. See the [KMP target test contract](steps/kmp-target-tests.md).

`createGradleStep(action, runtime?, labels?)` in the same workflow adapter module creates a caller-owned step for any Gradle task, for example `createGradleStep(":app:assembleDebug")`. It prefers the project wrapper (`gradlew` or `gradlew.bat`) and falls back to the installed `gradle` executable. The action is treated as one task name and restricted to letters, digits, `_`, `.`, `:`, and `-`; this prevents shell metacharacters from entering Windows batch invocation.

## Workflow adapter

`createTechnologySteps(technology, runtime?)` in `src/workflow/steps/code/technology-commands.ts` returns caller-owned steps that call the direct command utilities. Gradle build and test entries are composed through `createGradleStep`; other technologies retain their explicit command factories. It does not autodetect a project or select/register a workflow. Returned steps use `FactoryOptions.repositoryPath` and record each successful command's name, executable, arguments, exit code and source fingerprint in `TECHNOLOGY_COMMAND_EVIDENCE` only when the source is unchanged across execution. This command evidence is not project-validation approval. Use project validation with an explicit required-check policy for that gate. Steps throw on non-zero exit, timeout, missing executable, or source changes. Command output is retained in a temporary log; steps keep console output to the log path/status and include bounded diagnostics plus that path on failure.

The adapters use a five-minute timeout. Install the selected package manager, Gradle toolchain, project scripts, or Jest dependency in the target repository first. Project scripts and build plugins are executable code and may have side effects; review them before composing these steps.

## KMP Android APK steps

Import `createKmpApkBuildStep(task)` and `createKmpApkPushStep(apkPath, serials, authorize, install?, runtime?)` from `metafac/workflow/steps/code/kmp-android`. The build step runs the supplied Gradle task, for example `:app:assembleDebug`, using the wrapper and command evidence behavior of `createGradleStep`. It does not infer or verify the APK output path.

The push step resolves `apkPath` against `repositoryPath` (absolute paths are accepted), discovers connected devices with `adb devices`, and operates only on the explicit `serials` list. Every selected serial must be online and authorized; unknown, duplicate, or unavailable serials fail before device writes. The required host-owned `authorize` callback receives the full selected mutation set and must return "allow" before any push or install starts. If `install` is true, APK push and installation are distinct requested mutations; ADB uses `adb -s SERIAL install -r APK_PATH`, replacing an existing installation while retaining app data. Installation defaults to false, and the step never launches the APK.

No selected devices, ADB discovery failure, authorization denial/error/timeout, or a failed transfer/installation fails the operation. Earlier device changes are not rolled back and the `/data/local/tmp/<apk filename>` destination may be overwritten. The direct operation `pushApkToDevices(repositoryPath, apkPath, serials, authorize, install?, runtime?)` from `metafac/integrations/kmp-android` returns the selected serials. The `AndroidDeviceRuntime` callback is injectable and receives fixed 120-second push/install timeouts; the build step continues to use `TechnologyCommandRuntime`. See the [instrumentation guide](../how-to-guides/use-android-instrumentation.md) for explicitly filtered, bounded test runs.


Direct operations and runtime types: [`src/integrations/technology-commands.ts`](../../src/integrations/technology-commands.ts). Workflow step factory: [`src/workflow/steps/code/technology-commands.ts`](../../src/workflow/steps/code/technology-commands.ts).

## KMP Apple framework and SwiftPM steps

Import `createKmpAppleFrameworkBuildStep(targets, runtime?)` and `createKmpAppleSwiftPmPackageStep(options, runtime?)` from `metafac/workflow/steps/code/kmp-apple`. Select each Gradle task and expected repository-relative artifact path explicitly. The build step requires macOS with Xcode Command Line Tools and Swift; it reads XCFramework slice metadata or verifies a standalone framework's architectures, reports per-slice and complete-artifact SHA-256 values, and checks source stability.

The SwiftPM packaging step is separate from building. It creates an XCFramework ZIP and checksum-bound `Package.swift` in an existing repository directory from an explicit HTTPS archive URL, then validates the manifest with SwiftPM. It never uploads or publishes. See the [step contract](steps/kmp-apple.md) and [usage guide](../how-to-guides/use-kmp-apple-frameworks.md).
