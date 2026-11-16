import { z } from "zod";
import {
  buildAndroidApkSet,
  installAndroidApkSet,
  type AndroidApkSetBuildOptions,
  type AndroidApkSetBuildResult,
  type AndroidApkSetInstallOptions,
  type AndroidApkSetInstallResult,
  type AndroidApkSetRuntime,
  type AndroidApkSetSigningAuthorizer,
} from "../../../integrations/android-app-bundle.js";
import type { AndroidDeviceMutationAuthorizer, AndroidDeviceRuntime } from "../../../integrations/android-adb.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const ANDROID_APK_SET_BUILD_RESULTS = "androidApkSetBuildResults";
export const ANDROID_APK_SET_INSTALL_RESULTS = "androidApkSetInstallResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the app bundle and device specification.") })
  .describe("Repository for Android App Bundle APK-set operations.");
const contextSchema = z.object({}).describe("Android App Bundle operations need no prior workflow context.");

type ApkSetBuildSelection = Omit<AndroidApkSetBuildOptions, "repositoryPath">;
type ApkSetInstallSelection = Omit<AndroidApkSetInstallOptions, "repositoryPath">;

/** Builds and signs a device-specific APK set after host-owned signing authorization. */
export function createAndroidApkSetBuildStep(
  selection: ApkSetBuildSelection,
  authorizeSigning: AndroidApkSetSigningAuthorizer,
  runtime: AndroidApkSetRuntime = {},
): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection, signing: Object.freeze({ ...selection.signing }) });
  const description = `Builds and signs ${scopedSelection.outputPath} from ${scopedSelection.bundlePath} for the selected device specification.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "build-android-apk-set",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Build and sign Android APK set",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["bundletool"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Android APK-set build requires workflow runtime context");
      const result: AndroidApkSetBuildResult = await buildAndroidApkSet({ repositoryPath: input.repositoryPath, ...scopedSelection }, authorizeSigning, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(ANDROID_APK_SET_BUILD_RESULTS);
      metadata.set(ANDROID_APK_SET_BUILD_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      return null;
    },
  };
  return { name: "Build and sign Android APK set", description, action };
}

/** Installs a reviewed APK set on one explicitly selected and authorized device. */
export function createAndroidApkSetInstallStep(
  selection: ApkSetInstallSelection,
  authorize: AndroidDeviceMutationAuthorizer,
  runtime: AndroidApkSetRuntime = {},
  deviceRuntime: AndroidDeviceRuntime = {},
): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection });
  const description = `Installs ${scopedSelection.apkSetPath} on selected Android device ${scopedSelection.serial}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "install-android-apk-set",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Install Android APK set",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "remote-write"],
      credentials: [],
      requiredTools: ["adb", "bundletool"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Android APK-set installation requires workflow runtime context");
      const result: AndroidApkSetInstallResult = await installAndroidApkSet({ repositoryPath: input.repositoryPath, ...scopedSelection }, authorize, runtime, deviceRuntime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(ANDROID_APK_SET_INSTALL_RESULTS);
      metadata.set(ANDROID_APK_SET_INSTALL_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      return null;
    },
  };
  return { name: "Install Android APK set", description, action };
}
