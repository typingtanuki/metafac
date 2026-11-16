import { basename, resolve } from "node:path";
import {
  ADB_MUTATION_TIMEOUT_MS,
  adbCommandFailure,
  authorizeAndroidDeviceMutations,
  runAdbCommand,
  selectConnectedAndroidSerials,
  type AndroidDeviceMutation,
  type AndroidDeviceMutationAuthorizer,
  type AndroidDeviceRuntime,
} from "./android-adb.js";

/** Copies an APK only to selected devices after host authorization. */
export async function pushApkToDevices(
  repositoryPath: string,
  apkPath: string,
  serials: readonly string[],
  authorize: AndroidDeviceMutationAuthorizer,
  install = false,
  runtime: AndroidDeviceRuntime = {},
): Promise<string[]> {
  if (!repositoryPath?.trim()) throw new Error("Repository path is required");
  if (!apkPath?.trim() || apkPath.includes("\0")) throw new Error("APK path is required");
  if (typeof install !== "boolean") throw new Error("APK installation selection must be boolean");
  const root = resolve(repositoryPath);
  const source = resolve(root, apkPath);
  const selected = await selectConnectedAndroidSerials(root, serials, runtime);
  const destination = `/data/local/tmp/${basename(source)}`;
  const requests: AndroidDeviceMutation[] = selected.flatMap((serial) => [
    { operation: "push-apk", serial, apkPath: source, destination },
    ...(install ? [{ operation: "install-apk" as const, serial, apkPath: source }] : []),
  ]);
  await authorizeAndroidDeviceMutations(requests, authorize);
  for (const serial of selected) {
    const pushed = await runAdbCommand(["-s", serial, "push", source, destination], root, ADB_MUTATION_TIMEOUT_MS, runtime);
    if (pushed.exitCode !== 0) throw new Error(adbCommandFailure(`ADB push to ${serial}`, pushed));
    if (install) {
      const installed = await runAdbCommand(["-s", serial, "install", "-r", source], root, ADB_MUTATION_TIMEOUT_MS, runtime);
      if (installed.exitCode !== 0) throw new Error(adbCommandFailure(`ADB install on ${serial}`, installed));
    }
  }
  return selected;
}
