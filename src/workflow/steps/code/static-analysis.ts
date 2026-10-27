import { z } from "zod";
import { runStaticAnalysis, type StaticAnalysisCommand, type StaticAnalysisOptions, type StaticAnalysisRuntime, type StaticAnalysisResult } from "../../../integrations/static-analysis.js";
import type { Action, Check, Step } from "../../types.js";
import { checkMetadata } from "../../checks/contract.js";

export const STATIC_ANALYSIS_RESULT = "staticAnalysisResult";
const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Filesystem path to the repository where the analysis command runs.") }).describe("Repository input for the static analysis command.");
const actionContextSchema = z.object({}).describe("No workflow context is required to run static analysis.");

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
    tool: z.string().describe("Name of the static analysis tool that ran."),
    passed: z.boolean().describe("Whether the analysis command succeeded."),
    exitCode: z.number().describe("Process exit status returned by the tool."),
    summary: z.string().describe("Human-readable summary of the analysis result."),
  }).describe("Result metadata recorded by the static analysis action.") }).describe("Workflow metadata consumed by the static analysis check.");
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
