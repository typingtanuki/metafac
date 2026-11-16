import { z } from "zod";
import { runCompiler, type CompilerOptions } from "../../integrations/compilers.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";

export const COMPILER_RESULT = "compilerResult";

const inputSchema = z.object({
  projectPath: z.string().describe("Local filesystem path to the project to compile.").optional(),
  compiler: z.enum(["tsc", "javac", "gradle"]).describe("Compiler or build tool to run instead of detecting the project tool.").optional(),
  timeoutMs: z.number().describe("Maximum compiler runtime in milliseconds.").optional(),
}).describe("Optional settings for compiling the project.");
const contextSchema = z.object({}).describe("No workflow context fields are required.");

export const compileProjectAction: Action<CompilerOptions, typeof inputSchema, typeof contextSchema> = {
  id: "compile-project",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Compile project", summary: "Builds the project.", description: "Detects the project's compiler or an explicitly selected tool and runs a bounded build.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, compiler, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Compile project requires workflow runtime context");
    runtime.workflowContext.metadata.delete(COMPILER_RESULT);
    const root = projectPath ?? "";
    const { result, sourceFingerprint } = await withStableSource(root, () => runCompiler({ projectPath: root, compiler, timeoutMs }));
    runtime.workflowContext.metadata.set(COMPILER_RESULT, { ...result, sourceFingerprint });
    return null;
  },
};

