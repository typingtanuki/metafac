import { z } from "zod";
import { runGradleTests, type GradleTestOptions, type GradleTestRuntime } from "../../integrations/gradle-tests.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";


const inputSchema = z.object({
  projectPath: z.string().min(1).describe("Filesystem path to the Gradle project whose tests should run."),
  tailLines: z.number().int().nonnegative().optional().describe("Number of final output lines to show; defaults to 30."),
}).describe("Options for running the Gradle test task.");
const contextSchema = z.object({}).describe("No workflow context values are required.");

export function createRunGradleTestsAction(commandRuntime: GradleTestRuntime = {}): Action<GradleTestOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: "run-gradle-tests",
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return {
        title: "Run Gradle tests",
        summary: "Runs the Gradle test task and retains full output in a temporary file.",
        description: "Shows only the requested final lines of stdout/stderr, reports the full log path and exit code, and fails the action for a nonzero exit.",
        resultSchema: { type: "null" },
        effects: ["local-execution", "local-write"],
        credentials: [],
        requiredTools: [],
      };
    },
    async run(options) {
      const { result } = await withStableSource(options.projectPath, () => runGradleTests(options, commandRuntime));
      if (result.exitCode !== 0) {
        throw new Error(`Gradle tests failed (exit code ${result.exitCode}). Full output: ${result.outputFile} (${result.lineCount} lines).`);
      }
      return null;
    },
  };
}

export const runGradleTestsAction = createRunGradleTestsAction();
