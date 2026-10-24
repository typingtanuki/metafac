import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action, Check, Step } from "../workflow/types.js";
import { getSystemResources, type SystemResources } from "./system-resources.js";

const execFileAsync = promisify(execFile);
export const HOST_DIAGNOSTICS = "hostDiagnostics";
const MAX_PROCESSES_OUTPUT_BYTES = 1024 * 1024;

export type ProcessInfo = { pid: number; name: string };
export type HostDiagnostics = { resources: SystemResources; processes: ProcessInfo[] };
export type ProcessLimitOptions = { maximumProcesses: number };

function parseProcessList(stdout: string): ProcessInfo[] {
  const processes = stdout.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) throw new Error("Host process diagnostic returned invalid output");
    const pid = Number(match[1]);
    const name = match[2]!.trim();
    if (!Number.isSafeInteger(pid) || pid < 0 || !name) throw new Error("Host process diagnostic returned invalid process data");
    return { pid, name };
  });
  if (!processes.length) throw new Error("Host process diagnostic returned no process data");
  return processes;
}

function parseWindowsProcessList(stdout: string): ProcessInfo[] {
  const processes = stdout.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const match = line.match(/^"([^"]+)",\s*"?(\d+)"?/);
    if (!match) throw new Error("Host process diagnostic returned invalid output");
    return { pid: Number(match[2]), name: match[1]! };
  });
  if (!processes.length || processes.some(({ pid, name }) => !Number.isSafeInteger(pid) || pid < 0 || !name)) {
    throw new Error("Host process diagnostic returned invalid process data");
  }
  return processes;
}

async function listProcesses(): Promise<ProcessInfo[]> {
  const windows = process.platform === "win32";
  const executable = windows ? "tasklist" : "ps";
  const args = windows ? ["/FO", "CSV", "/NH"] : ["-eo", "pid=,comm="];
  try {
    const { stdout } = await execFileAsync(executable, args, { timeout: 5_000, maxBuffer: MAX_PROCESSES_OUTPUT_BYTES });
    return windows ? parseWindowsProcessList(stdout) : parseProcessList(stdout);
  } catch (error) {
    if (error instanceof Error && /Host process diagnostic/.test(error.message)) throw error;
    const code = error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
    throw new Error(`Host process diagnostic failed${code === undefined ? "" : ` (${code})`}`);
  }
}

export async function getHostDiagnostics(): Promise<HostDiagnostics> {
  const [resources, processes] = await Promise.all([Promise.resolve(getSystemResources()), listProcesses()]);
  return { resources, processes };
}

function isHostDiagnostics(value: unknown): value is HostDiagnostics {
  if (!value || typeof value !== "object") return false;
  const diagnostics = value as HostDiagnostics;
  return Array.isArray(diagnostics.processes) && diagnostics.processes.every((item) =>
    item && Number.isSafeInteger(item.pid) && item.pid >= 0 && typeof item.name === "string" && Boolean(item.name.trim())
  );
}

export const collectHostDiagnosticsAction: Action<object> = {
  name: "Collect host diagnostics",
  description: "Stores a read-only host resource snapshot and process list in workflow metadata.",
  async execute({ context }) {
    context.metadata.set(HOST_DIAGNOSTICS, await getHostDiagnostics());
  },
};

export const processCountCheck: Check<ProcessLimitOptions> = {
  name: "Process count is within limit",
  description: "Checks a collected process count without changing state.",
  check({ context, maximumProcesses }) {
    if (!Number.isSafeInteger(maximumProcesses) || maximumProcesses! < 1) return "Maximum process count must be a positive safe integer.";
    const diagnostics = context.metadata.get(HOST_DIAGNOSTICS);
    if (!isHostDiagnostics(diagnostics)) return "Host diagnostics have not been collected or are invalid.";
    return diagnostics.processes.length <= maximumProcesses!
      ? true
      : `${diagnostics.processes.length} processes exceed the limit of ${maximumProcesses}.`;
  },
};

export const collectHostDiagnosticsStep: Step<object> = {
  name: "Collect host diagnostics",
  description: "Capture host resources and process names without process command-line arguments.",
  action: collectHostDiagnosticsAction,
};
