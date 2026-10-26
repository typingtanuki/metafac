import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action, Check, Step } from "../workflow/types.js";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const STATIC_ANALYSIS_RESULT = "staticAnalysisResult";
export type StaticAnalysisResult = { tool: string; passed: boolean; exitCode: number; summary: string };
export type StaticAnalysisOptions = { repositoryPath: string };
export type StaticAnalysisRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
export type StaticAnalysisCommand = { name: string; file: string; args: string[]; timeoutMs?: number };

function validate(repositoryPath: string, command: StaticAnalysisCommand) {
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Repository path is required");
  if (!command.name?.trim() || !command.file?.trim()) throw new Error("Static analysis name and executable are required");
  if (!Array.isArray(command.args) || command.args.length > 64 || command.args.some((arg) => typeof arg !== "string" || !arg)) {
    throw new Error("Static analysis arguments must be an array of at most 64 non-empty strings");
  }
  const timeoutMs = command.timeoutMs ?? 120_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Static analysis timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  return { cwd: repositoryPath, timeoutMs };
}

async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("Static analysis timed out");
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}

export async function runStaticAnalysis(repositoryPath: string, command: StaticAnalysisCommand, runtime: StaticAnalysisRuntime = {}): Promise<StaticAnalysisResult> {
  const { cwd, timeoutMs } = validate(repositoryPath, command);
  const result = await (runtime.run ?? run)(command.file, command.args, cwd, timeoutMs);
  return {
    tool: command.name,
    passed: result.exitCode === 0,
    exitCode: result.exitCode,
    summary: result.exitCode === 0 ? `${command.name} passed` : `${command.name} failed (exit ${result.exitCode})${processDiagnostics(result)}`,
  };
}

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
