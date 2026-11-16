import { z } from "zod";
import {
  runAndroidManagedDeviceTests,
  type AndroidManagedDeviceOptions,
  type AndroidManagedDeviceTestResult,
  type ManagedAndroidDevice,
} from "../../../integrations/android-managed-devices.js";
import type { TechnologyCommandRuntime } from "../../../integrations/technology-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const ANDROID_MANAGED_DEVICE_RESULTS = "androidManagedDeviceTestResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the Android Gradle project and wrapper.") })
  .describe("Repository for caller-selected Gradle managed-device test tasks.");
const contextSchema = z.object({}).describe("Managed-device tests need no prior workflow context.");

export function createAndroidManagedDeviceTestStep(
  devices: readonly ManagedAndroidDevice[],
  runtime: TechnologyCommandRuntime = {},
): Step<FactoryOptions> {
  const description = `Runs ${devices.length} explicitly selected Android managed-device test task${devices.length === 1 ? "" : "s"}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "run-android-managed-device-tests",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Run Android managed-device tests",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: [],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Managed-device tests require workflow runtime context");
      const options: AndroidManagedDeviceOptions = { repositoryPath: input.repositoryPath, devices };
      const result: AndroidManagedDeviceTestResult = await runAndroidManagedDeviceTests(options, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(ANDROID_MANAGED_DEVICE_RESULTS);
      metadata.set(ANDROID_MANAGED_DEVICE_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`Android managed-device tests ${result.outcome}: ${result.failure ?? "validation failed"}`);
      return null;
    },
  };
  return { name: "Run Android managed-device tests", description, action };
}
