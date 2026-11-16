import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createGradleTaskCommand, runTechnologyCommand, type TechnologyCommandRuntime } from "./technology-commands.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import type { CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

const MAX_DEVICES = 32;
const MAX_REPORTS_PER_DEVICE = 16;
const skippedOutcomes = new Set(["UP-TO-DATE", "FROM-CACHE", "SKIPPED", "NO-SOURCE"]);

export type ManagedAndroidDeviceProvider = "local" | "firebase-test-lab";
export type ManagedAndroidDevice = {
  name: string;
  task: string;
  provider?: ManagedAndroidDeviceProvider;
  profile: string;
  apiLevel: number;
  systemImageSource?: string;
  abi?: string;
  reportPaths: readonly string[];
};
export type ManagedAndroidDeviceStatus = "executed" | "skipped" | "unavailable" | "failed";
export type ManagedAndroidProvisioning = "observed" | "blocked" | "not-reported";
export type ManagedAndroidDeviceResult = {
  device: ManagedAndroidDevice;
  taskPath: string;
  status: ManagedAndroidDeviceStatus;
  exitCode: number | null;
  args: string[];
  sdkRequirements: string[];
  provisioning: ManagedAndroidProvisioning;
  reports: { path: string; exists: boolean }[];
  outputFile?: string;
  lineCount?: number;
  failure?: string;
};
export type AndroidManagedDeviceTestResult = {
  devices: ManagedAndroidDeviceResult[];
  outcome: "passed" | "failed" | "tool-error" | "invalid-output" | "no-available-devices" | "no-executed-devices" | "source-changed";
  passed: boolean;
  sourceFingerprint: string;
  sourceStable: boolean;
  failure?: string;
};
export type AndroidManagedDeviceOptions = { repositoryPath: string; devices: readonly ManagedAndroidDevice[] };

const taskPattern = /^:?[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const profilePattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/u;
const imagePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const abiPattern = /^(?:x86|x86_64|armeabi-v7a|arm64-v8a)$/u;

type TaskEvidence = { found: boolean; outcome?: string; missing: boolean };
type ReportInventory = { path: string; exists: boolean }[];

function gradleTaskPath(task: string): string {
  return task.startsWith(":") ? task : `:${task}`;
}

function validateDevices(devices: readonly ManagedAndroidDevice[]): ManagedAndroidDevice[] {
  if (!Array.isArray(devices) || devices.length === 0 || devices.length > MAX_DEVICES) throw new Error(`Managed Android devices must contain between 1 and ${MAX_DEVICES} configurations`);
  const names = new Set<string>();
  const tasks = new Set<string>();
  return devices.map((device) => {
    if (!device || typeof device !== "object") throw new Error("Each managed Android device requires a configuration object");
    const provider = device.provider ?? "local";
    if (provider !== "local" && provider !== "firebase-test-lab") throw new Error("Managed Android provider must be local or firebase-test-lab");
    if (typeof device.name !== "string" || !identifierPattern.test(device.name)) throw new Error("Managed Android device name must be an identifier");
    if (typeof device.task !== "string" || !taskPattern.test(device.task)) throw new Error("Managed Android device task must be an explicit Gradle task path");
    if (typeof device.profile !== "string" || !profilePattern.test(device.profile) || device.profile.length > 128) throw new Error("Managed Android device profile is invalid");
    if (!Number.isInteger(device.apiLevel) || device.apiLevel < 27 || device.apiLevel > 100) throw new Error("Managed Android API level must be an integer from 27 to 100");
    if (provider === "local" && (typeof device.systemImageSource !== "string" || !imagePattern.test(device.systemImageSource))) {
      throw new Error("Local managed devices require a system image source");
    }
    if (provider === "local" && (typeof device.abi !== "string" || !abiPattern.test(device.abi))) throw new Error("Local managed devices require a supported system image ABI");
    if (device.systemImageSource !== undefined && !imagePattern.test(device.systemImageSource)) throw new Error("Managed device system image source is invalid");
    if (device.abi !== undefined && !abiPattern.test(device.abi)) throw new Error("Managed device ABI is invalid");
    if (!Array.isArray(device.reportPaths) || device.reportPaths.length === 0 || device.reportPaths.length > MAX_REPORTS_PER_DEVICE) {
      throw new Error(`Each managed Android device must select between 1 and ${MAX_REPORTS_PER_DEVICE} report paths`);
    }
    const taskPath = gradleTaskPath(device.task);
    if (names.has(device.name) || tasks.has(taskPath)) throw new Error("Managed Android device names and tasks must be unique");
    names.add(device.name);
    tasks.add(taskPath);
    const reportPaths = device.reportPaths.map((path: string) => {
      if (typeof path !== "string" || !path.trim() || path.includes("\0") || isAbsolute(path) || !/\.html$/iu.test(path)) {
        throw new Error("Managed Android report paths must be repository-relative HTML files");
      }
      return path;
    });
    return { ...device, provider, reportPaths };
  });
}

function sdkRequirements(device: ManagedAndroidDevice): string[] {
  const requirements = [`platform-tools`, `platforms;android-${device.apiLevel}`];
  if (device.provider !== "firebase-test-lab") {
    requirements.push("emulator", `system-images;android-${device.apiLevel};${device.systemImageSource};${device.abi}`);
  }
  return requirements;
}

async function visitOutputLines(result: CommandRunResult, visit: (line: string) => void): Promise<void> {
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

async function taskEvidence(result: CommandRunResult, taskPath: string, task: string): Promise<TaskEvidence> {
  const names = new Set([task, task.replace(/^:/u, ""), taskPath, taskPath.replace(/^:/u, "")]);
  let found = false;
  let outcome: string | undefined;
  let missing = false;
  await visitOutputLines(result, (line) => {
    const match = /^> Task (:\S+?)(?: (UP-TO-DATE|FROM-CACHE|SKIPPED|NO-SOURCE|FAILED))?$/u.exec(line.trim());
    if (match?.[1] === taskPath) {
      found = true;
      outcome = match[2];
    }
    const missingMatch = /Task ['"]([^'"]+)['"] not found/u.exec(line);
    if (missingMatch && names.has(missingMatch[1]!)) missing = true;
  });
  return { found, ...(outcome ? { outcome } : {}), missing };
}

async function provisioningStatus(result: CommandRunResult): Promise<ManagedAndroidProvisioning> {
  let observed = false;
  let blocked = false;
  await visitOutputLines(result, (line) => {
    if (/(?:sdk|system image|emulator).*(?:not found|missing|not installed|not accepted|unavailable)|license.*not accepted/iu.test(line)) blocked = true;
    if (/(?:download|install|provision|creat|start).*(?:system.?image|emulator|managed device|sdk package)/iu.test(line)) observed = true;
  });
  return blocked ? "blocked" : observed ? "observed" : "not-reported";
}

async function reportInventory(root: string, reportPaths: readonly string[]): Promise<ReportInventory> {
  const reports: ReportInventory = [];
  for (const relativePath of reportPaths) {
    const path = resolve(root, relativePath);
    const resolvedPath = relative(root, path);
    if (resolvedPath === ".." || resolvedPath.startsWith(`..${sep}`) || isAbsolute(resolvedPath)) throw new Error("Managed Android report path escapes the repository");
    try {
      const info = await lstat(path);
      if (!info.isFile()) throw new Error("Managed Android report path is not a regular file");
      const actualPath = await realpath(path);
      const actualRelativePath = relative(root, actualPath);
      if (actualRelativePath === ".." || actualRelativePath.startsWith(`..${sep}`) || isAbsolute(actualRelativePath)) throw new Error("Managed Android report resolves outside the repository");
      reports.push({ path: actualRelativePath.split(sep).join("/"), exists: true });
    } catch (error) {
      if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") {
        reports.push({ path: relativePath.split(sep).join("/"), exists: false });
        continue;
      }
      throw error;
    }
  }
  return reports;
}

function recordTarget(
  device: ManagedAndroidDevice,
  result: CommandRunResult | undefined,
  status: ManagedAndroidDeviceStatus,
  args: string[],
  reports: ReportInventory,
  provisioning: ManagedAndroidProvisioning,
  failure?: string,
): ManagedAndroidDeviceResult {
  return {
    device,
    taskPath: gradleTaskPath(device.task),
    status,
    exitCode: result?.exitCode ?? null,
    args,
    sdkRequirements: sdkRequirements(device),
    provisioning,
    reports,
    ...(result?.outputFile ? { outputFile: result.outputFile } : {}),
    ...(result?.lineCount === undefined ? {} : { lineCount: result.lineCount }),
    ...(failure ? { failure } : {}),
  };
}

export async function runAndroidManagedDeviceTests(
  options: AndroidManagedDeviceOptions,
  runtime: TechnologyCommandRuntime = {},
): Promise<AndroidManagedDeviceTestResult> {
  if (!options.repositoryPath?.trim()) throw new Error("Managed Android repository path is required");
  const repositoryPath = resolve(options.repositoryPath);
  const devices = validateDevices(options.devices);
  for (const device of devices) {
    for (const path of device.reportPaths) {
      const absolutePath = resolve(repositoryPath, path);
      const relativePath = relative(repositoryPath, absolutePath);
      if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error("Managed Android report paths must remain inside the repository");
    }
  }
  const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
  const results: ManagedAndroidDeviceResult[] = [];
  let outcome: AndroidManagedDeviceTestResult["outcome"] = "passed";
  let failure: string | undefined;
  for (const device of devices) {
    const command = await createGradleTaskCommand(device.task, repositoryPath);
    const args = [...command.args, "--console=plain"];
    let commandResult: CommandRunResult;
    try {
      commandResult = await runTechnologyCommand(command.file, args, repositoryPath, runtime);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      results.push(recordTarget(device, undefined, "failed", args, [], "not-reported", failure));
      outcome = "tool-error";
      break;
    }

    let evidence: TaskEvidence;
    let provisioning: ManagedAndroidProvisioning;
    let reports: ReportInventory;
    try {
      evidence = await taskEvidence(commandResult, gradleTaskPath(device.task), device.task);
      provisioning = await provisioningStatus(commandResult);
      reports = await reportInventory(repositoryPath, device.reportPaths);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      results.push(recordTarget(device, commandResult, "failed", args, [], "not-reported", failure));
      outcome = "invalid-output";
      break;
    }

    if (evidence.missing && commandResult.exitCode !== 0) {
      results.push(recordTarget(device, commandResult, "unavailable", args, reports, provisioning, "The selected managed-device test task is not registered in this Gradle project."));
      continue;
    }
    if (commandResult.exitCode !== 0 || evidence.outcome === "FAILED") {
      failure = `Managed-device task ${device.task} failed (exit ${commandResult.exitCode})${processDiagnostics(commandResult)}${fullOutputReference(commandResult)}`;
      results.push(recordTarget(device, commandResult, "failed", args, reports, provisioning, failure));
      outcome = "failed";
      continue;
    }
    if (!evidence.found) {
      failure = `Gradle did not report an outcome for managed-device task ${device.task}${fullOutputReference(commandResult)}`;
      results.push(recordTarget(device, commandResult, "failed", args, reports, provisioning, failure));
      outcome = "invalid-output";
      break;
    }

    const status: ManagedAndroidDeviceStatus = evidence.outcome && skippedOutcomes.has(evidence.outcome) ? "skipped" : "executed";
    if (status === "executed" && (reports.length === 0 || reports.every(({ exists }) => !exists))) {
      failure = `Managed-device task ${device.task} did not report an existing HTML test report${fullOutputReference(commandResult)}`;
      results.push(recordTarget(device, commandResult, "failed", args, reports, provisioning, failure));
      outcome = "failed";
      continue;
    }
    results.push(recordTarget(device, commandResult, status, args, reports, provisioning));
  }

  if (outcome === "passed" && results.every(({ status }) => status === "unavailable")) {
    outcome = "no-available-devices";
    failure = "None of the selected managed-device test tasks is registered in this Gradle project.";
  } else if (outcome === "passed" && results.every(({ status }) => status !== "executed")) {
    outcome = "no-executed-devices";
    failure = "No selected managed-device test task executed; all selected devices were skipped or unavailable.";
  }
  const sourceStable = sourceFingerprint === await workingTreeFingerprint(repositoryPath);
  if (!sourceStable) {
    outcome = "source-changed";
    failure = `Managed-device tests changed the source tree${failure ? `; ${failure}` : ""}`;
  }
  return {
    devices: results,
    outcome,
    passed: outcome === "passed",
    sourceFingerprint,
    sourceStable,
    ...(failure ? { failure } : {}),
  };
}
