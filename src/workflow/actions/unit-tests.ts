import { z } from "zod";
import { runUnitTests, type UnitTestOptions } from "../../integrations/unit-tests.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";

export const UNIT_TEST_RESULT = "unitTestResult";

const inputSchema = z.object({
  projectPath: z.string().optional().describe("Optional path to the project whose tests should run."),
  framework: z.enum(["jest", "node", "junit"]).optional().describe("Optional test framework override; omitted to detect the project framework."),
  timeoutMs: z.number().optional().describe("Optional test-run timeout in milliseconds."),
}).describe("Options for running the project's unit tests.");
const contextSchema = z.object({}).describe("No workflow context values are required.");

export const runUnitTestsAction: Action<UnitTestOptions, typeof inputSchema, typeof contextSchema> = {
  id: "run-unit-tests",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Run unit tests", summary: "Runs detected project tests.", description: "Detects the configured test framework and runs tests without embedding framework commands in the workflow.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, framework, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Run unit tests requires workflow runtime context");
    runtime.workflowContext.metadata.delete(UNIT_TEST_RESULT);
    const root = projectPath ?? "";
    const { result, sourceFingerprint } = await withStableSource(root, () => runUnitTests({ projectPath: root, framework, timeoutMs }));
    runtime.workflowContext.metadata.set(UNIT_TEST_RESULT, { ...result, sourceFingerprint });
    return null;
  },
};

