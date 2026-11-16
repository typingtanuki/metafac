# Inspect Android APK metadata and signatures

Use `inspectAndroidApk` for a direct inspection or compose `createAndroidApkInspectionStep` in a caller-owned workflow:

```ts
import { inspectAndroidApk } from "metafac/integrations/android-apk-inspection";
import { createAndroidApkInspectionStep } from "metafac/workflow/steps/code/android-apk-inspection";

const result = await inspectAndroidApk({
  repositoryPath: "/workspace/mobile",
  apkPath: "app/build/outputs/apk/debug/app-debug.apk",
});

const step = createAndroidApkInspectionStep({
  apkPath: "app/build/outputs/apk/debug/app-debug.apk",
});
```

`apkanalyzer` and `apksigner` must be available on `PATH`. The APK path may be relative to or absolute within the repository; symlinks and paths resolving outside the repository are rejected. Timeout defaults to 60 seconds and is bounded to five minutes.

The integration runs `apkanalyzer apk summary` and `apkanalyzer manifest print`, then `apksigner verify --print-certs`. It returns the package name, version code/name, retained manifest and signature log references, and SHA-256 of the APK inspected. It hashes the APK before and after tool execution and rejects results if the artifact changed. Full tool output remains in retained logs; manifest XML is available through `manifestOutputFile`.

`signatureVerified` means only that `apksigner` accepted the signature. `publisherIdentity` is always `not-assessed`; the listed signer certificate SHA-256 values are fingerprints, not a trust decision. Compare them with an independently maintained trusted-certificate policy when publisher identity matters. The workflow step stores evidence under `ANDROID_APK_INSPECTION_RESULTS` and fails if signature verification fails; the direct API returns `signatureVerified: false` for an invalid signature.

The tools execute locally and read the selected APK. They do not install, publish, or modify it. See the [step contract](../reference/steps/android-apk-inspection.md) and [capability index](../reference/capabilities.md).
