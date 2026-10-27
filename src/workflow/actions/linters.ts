import { z } from "zod";
import { runLinter, type LinterOptions } from "../../integrations/linters.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";

export const LINTER_RESULT = "linterResult";

const inputSchema = z.object({
  projectPath: z.string().describe("Local filesystem path to the project to lint.").optional(),
  tool: z.enum(["eslint", "biome", "ktlint", "prettier"]).describe("Linter to run instead of detecting the project's configured tool.").optional(),
  timeoutMs: z.number().describe("Maximum linter runtime in milliseconds.").optional(),
}).describe("Optional settings for linting the project.");
const contextSchema = z.object({}).describe("No workflow context fields are required.");

export const lintProjectAction: Action<LinterOptions, typeof inputSchema, typeof contextSchema> = {
  id: "lint-project",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Lint project", summary: "Checks project style.", description: "Selects the project's configured linter or an explicitly selected tool and checks without modifying files.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, tool, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Lint project requires workflow runtime context");
    runtime.workflowContext.metadata.set(LINTER_RESULT, await runLinter({ projectPath: projectPath ?? "", tool, timeoutMs }));
    return null;
  },
};

