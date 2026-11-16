# Generate and install APK sets from Android App Bundles

An `.aab` is not installable. Use `bundletool` to create a device-specific `.apks` archive, then install that archive separately:

```ts
import {
  buildAndroidApkSet,
  installAndroidApkSet,
} from "metafac/integrations/android-app-bundle";
import type { AndroidDeviceMutation } from "metafac/integrations/android-adb";
import type { AndroidApkSetSigningRequest } from "metafac/integrations/android-app-bundle";

const authorizeSigning = async (request: AndroidApkSetSigningRequest) => {
  // Host policy approves the exact input digest, output path, and signer mode.
  return "allow" as const;
};
const built = await buildAndroidApkSet({
  repositoryPath: "/workspace/mobile",
  bundlePath: "app/build/outputs/bundle/debug/app-debug.aab",
  deviceSpecPath: "device-specs/pixel.json",
  outputPath: "artifacts/pixel.apks",
  signing: { mode: "debug" },
}, authorizeSigning);

const authorizeInstall = async (requests: readonly AndroidDeviceMutation[]) => {
  // Host policy approves this exact serial and APK-set digest.
  return "allow" as const;
};
await installAndroidApkSet({
  repositoryPath: "/workspace/mobile",
  apkSetPath: built.apkSetPath,
  serial: "emulator-5554",
}, authorizeInstall);
```

`bundletool` must be on `PATH`; installation also requires `adb`. The AAB and device-spec JSON must be regular files inside the repository. The output `.apks` path must be inside the repository and must not already exist; existing artifacts are never overwritten. Each bundletool command has a 300-second maximum timeout. Results include SHA-256 digests for the source AAB, device specification, and generated APK set. Changes to the AAB or spec during generation invalidate the result.

APK-set signing and device installation are independent host-authorized operations. The signer choice is explicit: `debug` uses bundletool's debug signing; `keystore` accepts a keystore path, key alias, and password-file paths. Never provide password contents as arguments. Protect the password files and authorize the exact `AndroidApkSetSigningRequest` at the host. The `.aab` itself must already be built; this integration neither builds nor signs the bundle.

Installation checks ADB for the one selected connected serial, then requests authorization for the `install-apks` operation and APK-set digest before invoking `bundletool install-apks --device-id=...`. A successful signature or installation does not establish publisher identity. No device or artifact changes are rolled back after a partial tool failure.

See the [workflow step contract](../reference/steps/android-app-bundle.md), [APK inspection guide](inspect-android-apk.md), and [bundletool documentation](https://developer.android.com/tools/bundletool).
