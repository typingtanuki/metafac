import { runCompiler, type CompilerOptions } from "../../integrations/compilers.js";
import type { Action } from "../types.js";

export const COMPILER_RESULT = "compilerResult";

export const compileProjectAction: Action<CompilerOptions> = {
  name: "Compile project",
  description: "Detects the project's compiler or an explicitly selected tool and runs a bounded build.",
  async execute({ context, projectPath, compiler, timeoutMs }) {
    context.metadata.set(COMPILER_RESULT, await runCompiler({ projectPath: projectPath ?? "", compiler, timeoutMs }));
  },
};

