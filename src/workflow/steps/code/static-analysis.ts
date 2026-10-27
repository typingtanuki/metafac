import { runStaticAnalysis, type StaticAnalysisCommand, type StaticAnalysisOptions, type StaticAnalysisRuntime, type StaticAnalysisResult } from "../../../integrations/static-analysis.js";
import type { Action, Check, Step } from "../../types.js";

export const STATIC_ANALYSIS_RESULT = "staticAnalysisResult";

export function createStaticAnalysisStep(command: StaticAnalysisCommand, runtime: StaticAnalysisRuntime = {}): Step<StaticAnalysisOptions> {
  const action: Action<StaticAnalysisOptions> = {
    name: `Run ${command.name}`,
    description: `Runs ${command.name} without a shell and stores its result.`,
    async execute(options) {
      options.context.metadata.set(STATIC_ANALYSIS_RESULT, await runStaticAnalysis(options.repositoryPath ?? "", command, runtime));
    },
  };
  const check: Check<StaticAnalysisOptions> = {
    name: `${command.name} passed`,
    description: "Requires the static analysis result stored by this step to pass.",
    check(options) {
      const result = options.context.metadata.get(STATIC_ANALYSIS_RESULT) as StaticAnalysisResult | undefined;
      return result?.passed ? true : result?.summary ?? "Static analysis did not produce a result.";
    },
  };
  return { name: action.name, description: action.description, action, postExecutionGate: check };
}
