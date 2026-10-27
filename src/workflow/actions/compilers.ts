import { z } from "zod";
import { runCompiler, type CompilerOptions } from "../../integrations/compilers.js";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";

export const COMPILER_RESULT = "compilerResult";

const inputSchema = z.object({ projectPath: z.string().optional(), compiler: z.enum(["tsc", "javac", "gradle"]).optional(), timeoutMs: z.number().optional() });
const contextSchema = z.object({});

export const compileProjectAction: Action<CompilerOptions, typeof inputSchema, typeof contextSchema> = {
  id: "compile-project",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Compile project", summary: "Builds the project.", description: "Detects the project's compiler or an explicitly selected tool and runs a bounded build.", resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
  },
  async run({ projectPath, compiler, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Compile project requires workflow runtime context");
    runtime.workflowContext.metadata.set(COMPILER_RESULT, await runCompiler({ projectPath: projectPath ?? "", compiler, timeoutMs }));
    return null;
  },
};

