import { z } from "zod";
import { pushApkToDevices } from "../../../integrations/kmp-android.js";
import { validateAndroidSerials, type AndroidDeviceMutationAuthorizer, type AndroidDeviceRuntime } from "../../../integrations/android-adb.js";
import type { TechnologyCommandRuntime } from "../../../integrations/technology-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";
import { createGradleStep } from "./technology-commands.js";

/** Builds an APK with the caller-selected Gradle task. */
export function createKmpApkBuildStep(task: string, runtime: TechnologyCommandRuntime = {}): Step<FactoryOptions> {
  return createGradleStep(task, runtime, { name: "Build KMP APK", description: `Runs Gradle task ${task} to build an Android APK.` });
}

const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Project directory used to resolve the APK path and run ADB.") }).describe("Project containing the APK.");
const contextSchema = z.object({}).describe("No workflow context is required.");

/** Pushes an APK only to caller-selected ADB serials after host authorization. */
export function createKmpApkPushStep(
  apkPath: string,
  serials: readonly string[],
  authorize: AndroidDeviceMutationAuthorizer,
  install = false,
  runtime: AndroidDeviceRuntime = {},
): Step<FactoryOptions> {
  const selectedSerials = Object.freeze(validateAndroidSerials(serials));
  const name = "Push KMP APK to selected devices";
  const description = install
    ? `Copies and installs ${apkPath} on selected ADB devices: ${selectedSerials.join(", ")}.`
    : `Copies ${apkPath} to selected ADB devices: ${selectedSerials.join(", ")}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "push-kmp-apk-to-devices",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "remote-write"],
      credentials: [],
      requiredTools: ["adb"],
    }),
    async run(options) {
      await pushApkToDevices(options.repositoryPath, apkPath, selectedSerials, authorize, install, runtime);
      return null;
    },
  };
  return { name, description, action };
}
