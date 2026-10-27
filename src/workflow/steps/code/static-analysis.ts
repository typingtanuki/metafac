import { z } from "zod";
import { runStaticAnalysis, type StaticAnalysisCommand, type StaticAnalysisOptions, type StaticAnalysisRuntime, type StaticAnalysisResult } from "../../../integrations/static-analysis.js";
import type { Action, Check, Step } from "../../types.js";
import { checkMetadata } from "../../checks/contract.js";

export const STATIC_ANALYSIS_RESULT = "staticAnalysisResult";
const inputSchema = z.object({ repositoryPath: z.string().optional() });
const actionContextSchema = z.object({});

export function createStaticAnalysisStep(command: StaticAnalysisCommand, runtime: StaticAnalysisRuntime = {}): Step<StaticAnalysisOptions> {
  const operationId = command.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const action: Action<StaticAnalysisOptions, typeof inputSchema, typeof actionContextSchema> = {
    id: `run-${operationId}`,
    inputSchema,
    contextSchema: actionContextSchema,
    describe: () => ({
      title: `Run ${command.name}`,
      summary: `Runs ${command.name} without a shell and stores its result.`,
      description: `Runs ${command.name} without a shell and stores its result for the following check.`,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: [],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Workflow action runtime is required to record static analysis metadata");
      const result = await runStaticAnalysis(input.repositoryPath ?? "", command, runtime);
      workflowRuntime.workflowContext.metadata.set(STATIC_ANALYSIS_RESULT, result);
      return null;
    },
  };
  const checkContextSchema = z.object({ [STATIC_ANALYSIS_RESULT]: z.object({
    tool: z.string(),
    passed: z.boolean(),
    exitCode: z.number(),
    summary: z.string(),
  }) });
  const check: Check<StaticAnalysisOptions, typeof inputSchema, typeof checkContextSchema> = {
    id: `static-analysis-${operationId}-passed`,
    inputSchema,
    contextSchema: checkContextSchema,
    describe: () => checkMetadata(
      `${command.name} passed`,
      "Requires the static analysis result stored by this step to pass.",
      `Evaluates the stored ${command.name} result and reports its summary when it fails.`,
    ),
    evaluate(_input, context) {
      const result = context[STATIC_ANALYSIS_RESULT] as StaticAnalysisResult | undefined;
      return result?.passed ? true : result?.summary ?? "Static analysis did not produce a result.";
    },
  };
  return { name: action.describe().title, description: action.describe().summary, action, postExecutionGate: check };
}
