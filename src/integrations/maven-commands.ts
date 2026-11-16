import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

export const MAX_MAVEN_TIMEOUT_MS = 300_000;
const DEFAULT_MAVEN_TIMEOUT_MS = MAX_MAVEN_TIMEOUT_MS;
export type MavenOperation = "build" | "test" | "verify" | "package";
export type MavenCommandOptions = { projectPath: string; operation: MavenOperation; timeoutMs?: number };
export type MavenCommandRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult>;
};
export type MavenCommandResult = {
  operation: MavenOperation;
  goal: string;
  file: string;
  args: string[];
  passed: boolean;
  exitCode: number;
  summary: string;
  outputFile?: string;
  lineCount?: number;
};
export type MavenCommand = { file: string; args: string[]; goal: string };

const goals: Record<MavenOperation, string> = {
  build: "compile",
  test: "test",
  verify: "verify",
  package: "package",
};

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; }
  catch { return false; }
}

export async function createMavenCommand(operation: MavenOperation, projectPath: string): Promise<MavenCommand> {
  if (!projectPath?.trim()) throw new Error("Maven project path is required");
  if (!Object.hasOwn(goals, operation)) throw new Error("Maven operation must be build, test, verify, or package");
  const root = resolve(projectPath);
  const wrapper = process.platform === "win32" ? "mvnw.cmd" : "mvnw";
  const hasWrapper = await exists(join(root, wrapper));
  const goal = goals[operation];
  if (process.platform === "win32") {
    const script = hasWrapper ? "mvnw.cmd" : "mvn.cmd";
    return {
      file: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", `"${script} --batch-mode ${goal}"`],
      goal,
    };
  }
  return { file: hasWrapper ? "./mvnw" : "mvn", args: ["--batch-mode", goal], goal };
}

function validate(options: MavenCommandOptions): { root: string; operation: MavenOperation; timeoutMs: number } {
  if (!options.projectPath?.trim()) throw new Error("Maven project path is required");
  if (!Object.hasOwn(goals, options.operation)) throw new Error("Maven operation must be build, test, verify, or package");
  const timeoutMs = options.timeoutMs ?? DEFAULT_MAVEN_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_MAVEN_TIMEOUT_MS) {
    throw new Error(`Maven command timeout must be between 1000 and ${MAX_MAVEN_TIMEOUT_MS} milliseconds`);
  }
  return { root: resolve(options.projectPath), operation: options.operation, timeoutMs };
}

export async function runMavenCommand(
  options: MavenCommandOptions,
  runtime: MavenCommandRuntime = {},
): Promise<MavenCommandResult> {
  const { root, operation, timeoutMs } = validate(options);
  const command = await createMavenCommand(operation, root);
  const result = await (runtime.run ?? ((file, args, cwd, timeout) => runLoggedCommand({
    file,
    args,
    cwd,
    timeoutMs: timeout,
    tailLines: 30,
    printTail: false,
  })))(command.file, command.args, root, timeoutMs);
  if (result.timedOut) throw new Error(`Maven ${operation} timed out after ${timeoutMs} ms${fullOutputReference(result)}`);
  if (result.launchErrorCode === "ENOENT") throw new Error(`${command.file} is not installed${fullOutputReference(result)}`);
  const passed = result.exitCode === 0;
  return {
    operation,
    goal: command.goal,
    file: command.file,
    args: command.args,
    passed,
    exitCode: result.exitCode,
    summary: passed
      ? `Maven ${command.goal} passed${fullOutputReference(result)}`
      : `Maven ${command.goal} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}
