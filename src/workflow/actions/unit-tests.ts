import { z } from "zod";
import { runUnitTests, type UnitTestOptions } from "../../integrations/unit-tests.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";

export const UNIT_TEST_RESULT = "unitTestResult";

const inputSchema = z.object({ projectPath: z.string().optional(), framework: z.enum(["jest", "node", "junit"]).optional(), timeoutMs: z.number().optional() });
const contextSchema = z.object({});

export const runUnitTestsAction: Action<UnitTestOptions, typeof inputSchema, typeof contextSchema> = {
  id: "run-unit-tests",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Run unit tests", summary: "Runs detected project tests.", description: "Detects the configured test framework and runs tests without embedding framework commands in the workflow.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, framework, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Run unit tests requires workflow runtime context");
    runtime.workflowContext.metadata.set(UNIT_TEST_RESULT, await runUnitTests({ projectPath: projectPath ?? "", framework, timeoutMs }));
    return null;
  },
};

