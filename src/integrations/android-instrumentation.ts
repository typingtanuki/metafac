import {
  adbCommandFailure,
  authorizeAndroidDeviceMutations,
  runAdbCommand,
  selectConnectedAndroidSerials,
  visitCommandOutputLines,
  type AndroidDeviceMutation,
  type AndroidDeviceMutationAuthorizer,
  type AndroidDeviceRuntime,
} from "./android-adb.js";
import type { CommandRunResult } from "./command-output.js";

export const DEFAULT_INSTRUMENTATION_TIMEOUT_MS = 300_000;
export const MAX_INSTRUMENTATION_TIMEOUT_MS = 1_800_000;

type InstrumentationStatus = "passed" | "failed";
type InstrumentationDeviceResult = {
  serial: string;
  status: InstrumentationStatus;
  args: string[];
  exitCode: number | null;
  testsStarted: number;
  instrumentationCode?: number;
  outputFile?: string;
  lineCount?: number;
  failure?: string;
};
export type AndroidInstrumentationOptions = {
  repositoryPath: string;
  serials: readonly string[];
  testPackage: string;
  runnerClass: string;
  testClass: string;
  timeoutMs?: number;
};
export type AndroidInstrumentationResult = {
  devices: InstrumentationDeviceResult[];
  outcome: "passed" | "failed" | "tool-error";
  passed: boolean;
  failure?: string;
};

type InstrumentationEvidence = { testsStarted: number; instrumentationCode?: number; failed: boolean };
const packagePattern = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/u;
const testClassPattern = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*(?:#[A-Za-z_$][A-Za-z0-9_$]*)?$/u;

function validateOptions(options: AndroidInstrumentationOptions): { repositoryPath: string; serials: readonly string[]; timeoutMs: number } {
  if (!options.repositoryPath?.trim()) throw new Error("Android instrumentation repository path is required");
  if (typeof options.testPackage !== "string" || !packagePattern.test(options.testPackage)) throw new Error("Android test package must be a fully qualified package name");
  if (typeof options.runnerClass !== "string" || !packagePattern.test(options.runnerClass)) throw new Error("Android instrumentation runner must be a fully qualified class name");
  if (typeof options.testClass !== "string" || !testClassPattern.test(options.testClass)) {
    throw new Error("Android instrumentation requires one fully qualified test class or class#method filter");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_INSTRUMENTATION_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_INSTRUMENTATION_TIMEOUT_MS) {
    throw new Error(`Android instrumentation timeout must be from 1000 to ${MAX_INSTRUMENTATION_TIMEOUT_MS} ms`);
  }
  return { repositoryPath: options.repositoryPath, serials: options.serials, timeoutMs };
}

async function instrumentationEvidence(result: CommandRunResult): Promise<InstrumentationEvidence> {
  let testsStarted = 0;
  let instrumentationCode: number | undefined;
  let failed = false;
  await visitCommandOutputLines(result, (line) => {
    const status = /^INSTRUMENTATION_STATUS_CODE:\s*(-?\d+)\s*$/u.exec(line.trim());
    if (status?.[1] === "1") testsStarted++;
    if (status?.[1] === "-2") failed = true;
    const code = /^INSTRUMENTATION_CODE:\s*(-?\d+)\s*$/u.exec(line.trim());
    if (code) instrumentationCode = Number(code[1]);
    if (/FAILURES!!!|INSTRUMENTATION_FAILED|shortMsg=/u.test(line)) failed = true;
  });
  return { testsStarted, ...(instrumentationCode === undefined ? {} : { instrumentationCode }), failed };
}

function resultRecord(
  serial: string,
  args: string[],
  result: CommandRunResult | undefined,
  evidence: InstrumentationEvidence | undefined,
  failure?: string,
): InstrumentationDeviceResult {
  return {
    serial,
    status: failure ? "failed" : "passed",
    args,
    exitCode: result?.exitCode ?? null,
    testsStarted: evidence?.testsStarted ?? 0,
    ...(evidence?.instrumentationCode === undefined ? {} : { instrumentationCode: evidence.instrumentationCode }),
    ...(result?.outputFile ? { outputFile: result.outputFile } : {}),
    ...(result?.lineCount === undefined ? {} : { lineCount: result.lineCount }),
    ...(failure ? { failure } : {}),
  };
}

export async function runAndroidInstrumentationTests(
  options: AndroidInstrumentationOptions,
  authorize: AndroidDeviceMutationAuthorizer,
  runtime: AndroidDeviceRuntime = {},
): Promise<AndroidInstrumentationResult> {
  const { repositoryPath, serials, timeoutMs } = validateOptions(options);
  const selected = await selectConnectedAndroidSerials(repositoryPath, serials, runtime);
  const requests: AndroidDeviceMutation[] = selected.map((serial) => ({
    operation: "run-instrumentation",
    serial,
    testPackage: options.testPackage,
    runnerClass: options.runnerClass,
    testClass: options.testClass,
  }));
  await authorizeAndroidDeviceMutations(requests, authorize);

  const devices: InstrumentationDeviceResult[] = [];
  let outcome: AndroidInstrumentationResult["outcome"] = "passed";
  let failure: string | undefined;
  for (const serial of selected) {
    const args = ["-s", serial, "shell", "am", "instrument", "-w", "-r", "-e", "class", options.testClass, `${options.testPackage}/${options.runnerClass}`];
    let commandResult: CommandRunResult | undefined;
    let evidence: InstrumentationEvidence | undefined;
    let deviceFailure: string | undefined;
    try {
      commandResult = await runAdbCommand(args, repositoryPath, timeoutMs, runtime);
      evidence = await instrumentationEvidence(commandResult);
      if (commandResult.timedOut || commandResult.exitCode !== 0) deviceFailure = adbCommandFailure(`Android instrumentation on ${serial}`, commandResult);
      else if (evidence.failed) deviceFailure = `Android instrumentation failed on ${serial}${commandResult.outputFile ? `; full output: ${commandResult.outputFile}` : ""}`;
      else if (evidence.instrumentationCode !== -1) deviceFailure = `Android instrumentation did not report a successful completion on ${serial}${commandResult.outputFile ? `; full output: ${commandResult.outputFile}` : ""}`;
      else if (evidence.testsStarted === 0) deviceFailure = `Android instrumentation reported no tests executed on ${serial}${commandResult.outputFile ? `; full output: ${commandResult.outputFile}` : ""}`;
    } catch (error) {
      deviceFailure = error instanceof Error ? error.message : String(error);
      outcome = "tool-error";
    }
    if (deviceFailure) {
      devices.push(resultRecord(serial, args, commandResult, evidence, deviceFailure));
      failure ??= deviceFailure;
      if (outcome !== "tool-error") outcome = "failed";
      continue;
    }
    devices.push(resultRecord(serial, args, commandResult, evidence));
  }
  return { devices, outcome, passed: outcome === "passed", ...(failure ? { failure } : {}) };
}
