import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

export const MAX_ANDROID_DEVICE_SERIALS = 16;
export const ADB_DISCOVERY_TIMEOUT_MS = 15_000;
export const ADB_MUTATION_TIMEOUT_MS = 120_000;
export const ANDROID_MUTATION_POLICY_TIMEOUT_MS = 15_000;

export type AndroidDeviceMutation =
  | { operation: "push-apk"; serial: string; apkPath: string; destination: string }
  | { operation: "install-apk"; serial: string; apkPath: string }
  | { operation: "install-apks"; serial: string; apksPath: string; apksSha256: string }
  | { operation: "run-instrumentation"; serial: string; testPackage: string; runnerClass: string; testClass: string };
export type AndroidDeviceMutationAuthorizer = (requests: readonly AndroidDeviceMutation[]) => Promise<"allow" | "deny">;
export type AndroidDeviceRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult>;
};

const serialPattern = /^[A-Za-z0-9_.:-]+$/u;

export function validateAndroidSerials(serials: readonly string[]): string[] {
  if (!Array.isArray(serials) || serials.length === 0 || serials.length > MAX_ANDROID_DEVICE_SERIALS) {
    throw new Error(`Select between 1 and ${MAX_ANDROID_DEVICE_SERIALS} Android device serials`);
  }
  const selected = serials.map((serial) => {
    if (typeof serial !== "string" || !serialPattern.test(serial)) throw new Error("Android device serials must contain only letters, digits, _, ., :, or -");
    return serial;
  });
  if (new Set(selected).size !== selected.length) throw new Error("Android device serials must be unique");
  return selected;
}

export async function runAdbCommand(
  args: string[],
  repositoryPath: string,
  timeoutMs: number,
  runtime: AndroidDeviceRuntime = {},
): Promise<CommandRunResult> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error("ADB timeout must be a positive integer");
  const result = runtime.run
    ? await runtime.run("adb", args, repositoryPath, timeoutMs)
    : await runLoggedCommand({ file: "adb", args, cwd: repositoryPath, timeoutMs, printTail: false });
  if (result.launchErrorCode === "ENOENT") throw new Error(`ADB is not installed${fullOutputReference(result)}`);
  return result;
}

export async function visitCommandOutputLines(result: CommandRunResult, visit: (line: string) => void): Promise<void> {
  if (result.stdout !== undefined || result.stderr !== undefined) {
    for (const line of `${result.stdout ?? ""}\n${result.stderr ?? ""}`.split(/\r?\n/u)) visit(line);
    return;
  }
  if (result.outputFile) {
    const lines = createInterface({ input: createReadStream(result.outputFile), crlfDelay: Infinity });
    for await (const line of lines) visit(line);
    return;
  }
  for (const line of result.tail ?? []) visit(line);
}

export async function selectConnectedAndroidSerials(
  repositoryPath: string,
  serials: readonly string[],
  runtime: AndroidDeviceRuntime = {},
): Promise<string[]> {
  const selected = validateAndroidSerials(serials);
  const result = await runAdbCommand(["devices"], repositoryPath, ADB_DISCOVERY_TIMEOUT_MS, runtime);
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(adbCommandFailure("ADB device discovery", result));
  }
  const connected = new Set<string>();
  await visitCommandOutputLines(result, (line) => {
    const match = /^(\S+)\s+device(?:\s.*)?$/u.exec(line.trim());
    if (match) connected.add(match[1]!);
  });
  const unavailable = selected.filter((serial) => !connected.has(serial));
  if (unavailable.length) throw new Error(`Selected ADB devices are not connected and authorized: ${unavailable.join(", ")}`);
  return selected;
}

export async function authorizeAndroidDeviceMutations(
  requests: readonly AndroidDeviceMutation[],
  authorize: AndroidDeviceMutationAuthorizer,
): Promise<void> {
  if (!Array.isArray(requests) || requests.length === 0) throw new Error("At least one Android device mutation must be authorized");
  if (typeof authorize !== "function") throw new Error("A host-owned Android device mutation authorizer is required");
  let timer: NodeJS.Timeout | undefined;
  try {
    const decision = await Promise.race([
      Promise.resolve().then(() => authorize(requests)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Android device mutation authorization timed out")), ANDROID_MUTATION_POLICY_TIMEOUT_MS);
      }),
    ]);
    if (decision !== "allow") throw new Error("Android device mutations were not authorized");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function adbCommandFailure(label: string, result: CommandRunResult): string {
  const status = result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`;
  return `${label} ${status}${processDiagnostics(result)}${fullOutputReference(result)}`;
}
