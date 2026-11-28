---

id: "android-app-bundle"
title: "Android App Bundle APK-set steps"
revision: 2
trailingNewlines: 0
---

# Android App Bundle APK-set steps

`createAndroidApkSetBuildStep(selection, authorizeSigning, runtime?)` creates a step that runs `bundletool build-apks` for one repository-contained AAB and device specification. It requires an explicit signing mode and a host-owned authorization callback. Output must be a new `.apks` file; existing outputs are never overwritten.

`createAndroidApkSetInstallStep(selection, authorize, runtime?, deviceRuntime?)` installs one existing APK set on one explicitly selected serial. It checks ADB connectivity and asks the host to authorize the exact `install-apks` operation, serial, path, and APK-set SHA-256 before invoking bundletool.

- Build selection: `bundlePath`, `deviceSpecPath`, `outputPath`, explicit `signing` (`debug` or `keystore`), optional `timeoutMs`.
- Install selection: `apkSetPath`, one `serial`, optional `timeoutMs`.
- Each timeout is bounded to 1,000–300,000 ms.
- Build results are stored under `ANDROID_APK_SET_BUILD_RESULTS`; install results under `ANDROID_APK_SET_INSTALL_RESULTS`.
- Evidence includes input and output artifact digests and retained command-log references.
- Signing and installation use separate authorization callbacks. Keystore password values are never accepted as arguments; keystore signing uses protected password-file paths.
- Build fails on changed inputs, tool errors, authorization denial, or pre-existing output. Install fails on disconnected devices, changed APK sets, command errors, or authorization denial.

The [usage guide](../../how-tos/use-android-app-bundles.md) describes inputs, signing, effects, and failure behavior.
