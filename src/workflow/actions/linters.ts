import { runLinter, type LinterOptions } from "../../integrations/linters.js";
import type { Action } from "../types.js";

export const LINTER_RESULT = "linterResult";

export const lintProjectAction: Action<LinterOptions> = {
  name: "Lint project",
  description: "Selects the project's configured linter or an explicitly selected tool and checks without modifying files.",
  async execute({ context, projectPath, tool, timeoutMs }) {
    context.metadata.set(LINTER_RESULT, await runLinter({ projectPath: projectPath ?? "", tool, timeoutMs }));
  },
};

