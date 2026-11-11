import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";
const MAX_TIMEOUT_MS = 300_000;
export type StaticAnalysisResult = { tool: string; passed: boolean; exitCode: number; summary: string; outputFile?: string; lineCount?: number };
export type StaticAnalysisOptions = { repositoryPath: string };
export type StaticAnalysisRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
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
  return runLoggedCommand({ file, args, cwd, timeoutMs, tailLines: 30, printTail: false });
}

export async function runStaticAnalysis(repositoryPath: string, command: StaticAnalysisCommand, runtime: StaticAnalysisRuntime = {}): Promise<StaticAnalysisResult> {
  const { cwd, timeoutMs } = validate(repositoryPath, command);
  const result = await (runtime.run ?? run)(command.file, command.args, cwd, timeoutMs);
  if (result.timedOut) throw new Error(`Static analysis timed out${fullOutputReference(result)}`);
  if (result.launchErrorCode === "ENOENT") throw new Error(`${command.file} is not installed${fullOutputReference(result)}`);
  const passed = result.exitCode === 0;
  return {
    tool: command.name,
    passed,
    exitCode: result.exitCode,
    summary: passed
      ? `${command.name} passed${fullOutputReference(result)}`
      : `${command.name} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}

