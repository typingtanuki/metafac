import { z } from "zod";
import {
  runAndroidInstrumentationTests,
  type AndroidInstrumentationOptions,
  type AndroidInstrumentationResult,
} from "../../../integrations/android-instrumentation.js";
import type { AndroidDeviceMutationAuthorizer, AndroidDeviceRuntime } from "../../../integrations/android-adb.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const ANDROID_INSTRUMENTATION_RESULTS = "androidInstrumentationResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the Android project and ADB working directory.") })
  .describe("Repository for explicitly scoped Android instrumentation tests.");
const contextSchema = z.object({}).describe("Android instrumentation needs no prior workflow context.");

type SelectedInstrumentation = Omit<AndroidInstrumentationOptions, "repositoryPath">;

export function createAndroidInstrumentationTestStep(
  selection: SelectedInstrumentation,
  authorize: AndroidDeviceMutationAuthorizer,
  runtime: AndroidDeviceRuntime = {},
): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection, serials: Object.freeze([...selection.serials]) });
  const description = `Runs ${scopedSelection.testClass} on selected Android devices: ${scopedSelection.serials.join(", ")}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "run-android-instrumentation-tests",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Run Android instrumentation tests",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "remote-write"],
      credentials: [],
      requiredTools: ["adb"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Android instrumentation requires workflow runtime context");
      const options: AndroidInstrumentationOptions = { repositoryPath: input.repositoryPath, ...scopedSelection };
      const result: AndroidInstrumentationResult = await runAndroidInstrumentationTests(options, authorize, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(ANDROID_INSTRUMENTATION_RESULTS);
      metadata.set(ANDROID_INSTRUMENTATION_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`Android instrumentation ${result.outcome}: ${result.failure ?? "test validation failed"}`);
      return null;
    },
  };
  return { name: "Run Android instrumentation tests", description, action };
}
