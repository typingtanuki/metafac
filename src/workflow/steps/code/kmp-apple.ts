import { z } from "zod";
import {
  buildKmpAppleFrameworks,
  packageKmpAppleFrameworkForSwiftPm,
  type KmpAppleFrameworkBuildResult,
  type KmpAppleFrameworkTarget,
  type KmpAppleRuntime,
  type KmpSwiftPmPackageOptions,
  type KmpSwiftPmPackageResult,
} from "../../../integrations/kmp-apple.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const KMP_APPLE_FRAMEWORK_RESULTS = "kmpAppleFrameworkResults";
export const KMP_SWIFTPM_PACKAGE_RESULTS = "kmpSwiftPmPackageResults";

const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the Kotlin Multiplatform Gradle project and Apple artifacts.") });
const contextSchema = z.object({}).describe("KMP Apple artifact steps need no prior workflow context.");

function appendResult<T>(metadata: Map<string, unknown>, key: string, result: T): void {
  const previous = metadata.get(key);
  metadata.set(key, [...(Array.isArray(previous) ? previous : []), result]);
}

/** Builds explicitly selected framework/XCFramework Gradle tasks and records slice hashes. */
export function createKmpAppleFrameworkBuildStep(targets: readonly KmpAppleFrameworkTarget[], runtime: KmpAppleRuntime = {}): Step<FactoryOptions> {
  if (targets.length === 0) throw new Error("At least one KMP Apple framework target is required");
  const selectedTargets = targets.map((target) => ({ ...target }));
  const name = "Build KMP Apple frameworks";
  const description = `Runs explicitly selected Gradle tasks for ${selectedTargets.map(({ target }) => target).join(", ")}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "build-kmp-apple-frameworks",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["git", "Gradle wrapper or Gradle", "xcodebuild", "swift", "plutil", ...(selectedTargets.some(({ kind }) => kind === "framework") ? ["xcrun"] : [])],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("KMP Apple framework build requires workflow runtime context");
      const result: KmpAppleFrameworkBuildResult = await buildKmpAppleFrameworks({ repositoryPath: input.repositoryPath, targets: selectedTargets }, runtime);
      appendResult(actionRuntime.workflowContext.metadata, KMP_APPLE_FRAMEWORK_RESULTS, result);
      return null;
    },
  };
  return { name, description, action };
}

/** Creates a separate SwiftPM binary package from an existing XCFramework. */
export function createKmpAppleSwiftPmPackageStep(
  packageOptions: Omit<KmpSwiftPmPackageOptions, "repositoryPath">,
  runtime: KmpAppleRuntime = {},
): Step<FactoryOptions> {
  const selectedOptions = { ...packageOptions };
  const name = "Package KMP Apple XCFramework for SwiftPM";
  const description = `Creates a SwiftPM binary package for ${selectedOptions.xcframeworkPath}; does not publish it.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "package-kmp-apple-framework-for-swiftpm",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["git", "xcodebuild", "swift", "plutil", "ditto"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("KMP SwiftPM packaging requires workflow runtime context");
      const result: KmpSwiftPmPackageResult = await packageKmpAppleFrameworkForSwiftPm({ ...selectedOptions, repositoryPath: input.repositoryPath }, runtime);
      appendResult(actionRuntime.workflowContext.metadata, KMP_SWIFTPM_PACKAGE_RESULTS, result);
      return null;
    },
  };
  return { name, description, action };
}
