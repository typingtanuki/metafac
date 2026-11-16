import { z } from "zod";
import {
  inspectAndroidApk,
  type AndroidApkInspectionOptions,
  type AndroidApkInspectionResult,
  type AndroidApkInspectionRuntime,
} from "../../../integrations/android-apk-inspection.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const ANDROID_APK_INSPECTION_RESULTS = "androidApkInspectionResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the selected APK.") })
  .describe("Repository for Android APK metadata and signature inspection.");
const contextSchema = z.object({}).describe("Android APK inspection needs no prior workflow context.");

type SelectedApk = Omit<AndroidApkInspectionOptions, "repositoryPath">;

/** Inspects APK metadata and verifies its signature without asserting publisher trust. */
export function createAndroidApkInspectionStep(
  selection: SelectedApk,
  runtime: AndroidApkInspectionRuntime = {},
): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection });
  const description = `Inspects ${scopedSelection.apkPath} metadata and verifies its APK signature.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "inspect-android-apk",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Inspect Android APK",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "read-only"],
      credentials: [],
      requiredTools: ["apkanalyzer", "apksigner"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Android APK inspection requires workflow runtime context");
      const result: AndroidApkInspectionResult = await inspectAndroidApk({ repositoryPath: input.repositoryPath, ...scopedSelection }, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(ANDROID_APK_INSPECTION_RESULTS);
      metadata.set(ANDROID_APK_INSPECTION_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.signatureVerified) throw new Error(`Android APK signature verification failed for digest ${result.artifactSha256}`);
      return null;
    },
  };
  return { name: "Inspect Android APK", description, action };
}
