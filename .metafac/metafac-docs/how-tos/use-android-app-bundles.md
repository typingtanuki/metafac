---

id: "use-android-app-bundles"
title: "Generate and install APK sets from Android App Bundles"
revision: 2
trailingNewlines: 1
description: "How-to for Generate and install APK sets from Android App Bundles; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Generate and install APK sets from Android App Bundles

The Rust crate exposes `metafac::android_app_bundle::build_android_apk_set` and `install_android_apk_set`. Building requires `AndroidApkSetBuildOptions` and an `AndroidApkSetSigningAuthorizer`; installation requires `AndroidApkSetInstallOptions` and an `AndroidDeviceMutationAuthorizer`.

An `.aab` is not installable. Use `bundletool` to create a device-specific `.apks` archive, then install that archive separately. `bundletool` must be on `PATH`; installation also requires `adb`. The AAB and device-spec JSON must be regular files inside the repository. The output `.apks` path must be inside the repository and must not already exist; existing artifacts are never overwritten. Each bundletool command has a 300-second maximum timeout. Results include SHA-256 digests for the source AAB, device specification, and generated APK set; changes to the AAB or spec during generation invalidate the result.

APK-set signing and device installation are independent host-authorized operations. The signer choice is explicit: debug signing or keystore signing. Never provide password contents as arguments. Protect password files and authorize the exact signing request. The `.aab` must already be built; this integration neither builds nor signs the bundle.

Installation checks ADB for the selected connected serial, then requests authorization for the install operation and APK-set digest before invoking bundletool. A successful signature or installation does not establish publisher identity. No device or artifact changes are rolled back after a partial tool failure.

See the [APK inspection guide](inspect-android-apk.md) and [bundletool documentation](https://developer.android.com/tools/bundletool).
