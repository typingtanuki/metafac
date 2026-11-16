import { z } from "zod";
import { runUnitTests, type UnitTestOptions } from "../../integrations/unit-tests.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";

export const UNIT_TEST_RESULT = "unitTestResult";

const inputSchema = z.object({
  projectPath: z.string().optional().describe("Optional path to the project whose tests should run."),
  framework: z.enum(["jest", "node", "junit", "vitest", "playwright"]).optional().describe("Optional test framework override; omitted to detect a unit-test framework."),
  scope: z.enum(["unit", "browser", "end-to-end"]).optional().describe("Test intent. Browser and end-to-end tests require an explicit scope."),
  projects: z.array(z.string().min(1).max(64)).max(32).optional().describe("Optional configured Vitest/Playwright project names; required for browser scope."),
  timeoutMs: z.number().optional().describe("Optional test-run timeout in milliseconds."),
}).describe("Options for running project tests; browser/end-to-end scope is explicit and opt-in.");
const contextSchema = z.object({}).describe("No workflow context values are required.");

export const runUnitTestsAction: Action<UnitTestOptions, typeof inputSchema, typeof contextSchema> = {
  id: "run-unit-tests",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Run project tests", summary: "Runs the selected project test framework and scope.", description: "Detects a supported unit-test framework or runs an explicitly selected Vitest/Playwright suite with caller-declared unit, browser, or end-to-end scope.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, framework, scope, projects, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Run project tests requires workflow runtime context");
    runtime.workflowContext.metadata.delete(UNIT_TEST_RESULT);
    const root = projectPath ?? "";
    const { result, sourceFingerprint } = await withStableSource(root, () => runUnitTests({ projectPath: root, framework, scope, projects, timeoutMs }));
    runtime.workflowContext.metadata.set(UNIT_TEST_RESULT, { ...result, sourceFingerprint });
    return null;
  },
};

