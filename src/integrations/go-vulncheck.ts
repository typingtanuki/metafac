import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import { createGoCommand, resolveGoWorkspace } from "./go-commands.js";

const execFile = promisify(nodeExecFile);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_AGE_DAYS = 7;

export type GoVulncheckOptions = {
  repositoryPath: string;
  workspacePath?: string;
  packagePatterns?: string[];
  timeoutMs?: number;
};

export type GoVulnerabilityFinding = {
  advisoryId: string;
  reachability: "dependency-only" | "call-path";
  callPathCount: number;
  fixedVersion?: string;
};

export type GoVulncheckResult = {
  tool: "govulncheck";
  workspacePath: string;
  packagePatterns: string[];
  passed: boolean;
  findings: GoVulnerabilityFinding[];
  vulnerabilityCount: number;
  dependencyOnlyCount: number;
  callPathCount: number;
  databaseLastModified?: string;
  databaseAgeDays?: number;
  databaseFreshness: "recent" | "stale" | "unknown";
  summary: string;
};

export type GoVulncheckRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{
    exitCode: number | null;
    stdout?: string;
    stderr?: string;
    timedOut?: boolean;
    launchErrorCode?: string;
  }>;
  now?: () => Date;
};

type JsonRecord = Record<string, unknown>;
type ParsedStream = { databaseLastModified?: string; findings: GoVulnerabilityFinding[] };

async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: "utf8" });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
      ...(failure.killed ? { timedOut: true } : {}),
      ...(failure.code === "ENOENT" ? { launchErrorCode: "ENOENT" } : {}),
    };
  }
}


function timeoutOption(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw new Error("timeoutMs must be an integer between 1 and 300000");
  return timeout;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonStream(output: string): ParsedStream {
  const lines = output.split(/\r?\n/u).filter((line) => line.trim() !== "");
  if (!lines.length || lines.length > 100_000) throw new Error("invalid");
  let configured = false;
  let databaseLastModified: string | undefined;
  const records = new Map<string, { reachable: boolean; callPathCount: number; fixedVersion?: string }>();
  for (const line of lines) {
    let message: unknown;
    try { message = JSON.parse(line) as unknown; } catch { throw new Error("invalid"); }
    if (!isRecord(message)) throw new Error("invalid");
    const fields = ["config", "progress", "osv", "finding"].filter((key) => key in message);
    if (fields.length !== 1) throw new Error("invalid");
    if ("config" in message) {
      if (configured || !isRecord(message.config) || message.config.protocol_version !== "v1.0.0") throw new Error("invalid");
      configured = true;
      const modified = message.config.db_last_modified;
      if (modified !== undefined) {
        if (typeof modified !== "string" || !Number.isFinite(Date.parse(modified))) throw new Error("invalid");
        databaseLastModified = new Date(modified).toISOString();
      }
    } else if ("progress" in message) {
      if (!isRecord(message.progress)) throw new Error("invalid");
    } else if ("osv" in message) {
      if (!isRecord(message.osv) || typeof message.osv.id !== "string") throw new Error("invalid");
    } else {
      if (!isRecord(message.finding) || typeof message.finding.osv !== "string" || !message.finding.osv) throw new Error("invalid");
      const finding = message.finding;
      const trace = finding.trace;
      if (trace !== undefined && (!Array.isArray(trace) || trace.some((frame) => !isRecord(frame)))) throw new Error("invalid");
      const hasCallPath = Array.isArray(trace) && trace.length > 1 && trace.some((frame) => typeof (frame as JsonRecord).function === "string");
      const advisoryId = finding.osv as string;
      const previous = records.get(advisoryId) ?? { reachable: false, callPathCount: 0 };
      const fixedVersion = typeof finding.fixed_version === "string" && finding.fixed_version ? finding.fixed_version : previous.fixedVersion;
      records.set(advisoryId, {
        reachable: previous.reachable || hasCallPath,
        callPathCount: previous.callPathCount + (hasCallPath ? 1 : 0),
        ...(fixedVersion === undefined ? {} : { fixedVersion }),
      });
    }
  }
  if (!configured) throw new Error("invalid");
  const findings = [...records.entries()].map(([advisoryId, finding]) => ({
    advisoryId,
    reachability: finding.reachable ? "call-path" as const : "dependency-only" as const,
    callPathCount: finding.callPathCount,
    ...(finding.fixedVersion === undefined ? {} : { fixedVersion: finding.fixedVersion }),
  })).sort((left, right) => left.advisoryId.localeCompare(right.advisoryId));
  return { ...(databaseLastModified ? { databaseLastModified } : {}), findings };
}

/** Runs govulncheck against explicit Go package patterns and returns sanitized findings and database-content age. */
export async function runGoVulncheck(options: GoVulncheckOptions, runtime: GoVulncheckRuntime = {}): Promise<GoVulncheckResult> {
  const cwd = (await resolveGoWorkspace(options.repositoryPath, options.workspacePath)).workspaceRoot;
  const packagePatterns = options.packagePatterns ?? ["./..."];
  try { createGoCommand("list", packagePatterns); }
  catch { throw new Error("packagePatterns must be valid, unique Go package patterns"); }
  const timeoutMs = timeoutOption(options.timeoutMs);
  const safeArgs = ["-json", ...packagePatterns];
  let result: Awaited<ReturnType<NonNullable<GoVulncheckRuntime["run"]>>>;
  try { result = await (runtime.run ?? run)("govulncheck", safeArgs, cwd, timeoutMs); }
  catch { throw new Error("govulncheck could not be executed"); }
  if (result.timedOut) throw new Error("govulncheck timed out");
  if (result.launchErrorCode) throw new Error("govulncheck is not installed");
  if (result.exitCode !== 0) throw new Error("govulncheck failed; raw output may contain private source paths");
  let parsed: ParsedStream;
  try { parsed = parseJsonStream(result.stdout ?? ""); }
  catch { throw new Error("govulncheck returned invalid or unsupported JSON output"); }
  const now = (runtime.now ?? (() => new Date()))();
  const databaseAgeDays = parsed.databaseLastModified ? Math.floor((now.getTime() - Date.parse(parsed.databaseLastModified)) / 86_400_000) : undefined;
  const databaseFreshness = databaseAgeDays === undefined || databaseAgeDays < 0 ? "unknown" : databaseAgeDays <= MAX_AGE_DAYS ? "recent" : "stale";
  const dependencyOnlyCount = parsed.findings.filter((finding) => finding.reachability === "dependency-only").length;
  const callPathCount = parsed.findings.reduce((count, finding) => count + finding.callPathCount, 0);
  const vulnerabilityCount = parsed.findings.length;
  return {
    tool: "govulncheck",
    workspacePath: options.workspacePath ?? ".",
    packagePatterns: [...packagePatterns],
    passed: vulnerabilityCount === 0,
    findings: parsed.findings,
    vulnerabilityCount,
    dependencyOnlyCount,
    callPathCount,
    ...(parsed.databaseLastModified === undefined ? {} : { databaseLastModified: parsed.databaseLastModified }),
    ...(databaseAgeDays === undefined || databaseAgeDays < 0 ? {} : { databaseAgeDays }),
    databaseFreshness,
    summary: vulnerabilityCount === 0
      ? "govulncheck found no known Go vulnerabilities"
      : `govulncheck found ${vulnerabilityCount} vulnerability group(s): ${dependencyOnlyCount} dependency-only, ${callPathCount} call-path finding(s)`,
  };
}
