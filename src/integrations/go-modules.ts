import { execFile as nodeExecFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 300_000;

export type GoModuleRuntime = {
  run?: (args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number | null; stdout?: string; stderr?: string; timedOut?: boolean; launchErrorCode?: string }>;
};

export type GoModuleIntegrityResult = {
  passed: boolean;
  check: "module-cache-integrity";
  publisherVerification: "not-assessed";
  summary: string;
};

export type GoModulePrivacyResult = {
  check: "module-privacy-configuration";
  settings: {
    privatePatternsConfigured: boolean;
    privatePatternCount: number;
    proxyBypass: "GONOPROXY" | "GOPRIVATE-default" | "none";
    checksumBypass: "GONOSUMDB" | "GOPRIVATE-default" | "none";
    checksumDatabase: "default" | "disabled" | "custom";
    proxies: Array<{ kind: "proxy" | "direct" | "off" | "invalid"; fallback: "404/410-only" | "any-error" | "none" }>;
  };
  summary: string;
};

type GoRunnerResult = { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean; launchErrorCode?: string };
type GoEnv = { GOPRIVATE?: string; GONOPROXY?: string; GONOSUMDB?: string; GOPROXY?: string; GOSUMDB?: string };

async function runGo(args: string[], cwd: string, timeoutMs: number): Promise<GoRunnerResult> {
  try {
    const result = await execFile("go", args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: "utf8" });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
      ...(failure.killed ? { timedOut: true } : {}),
      ...(typeof failure.code === "string" ? { launchErrorCode: failure.code } : {}),
    };
  }
}

async function resolveWorkspace(repositoryPath: string, workspacePath = "."): Promise<string> {
  if (!repositoryPath.trim()) throw new Error("repositoryPath is required for Go module checks");
  if (!workspacePath.trim() || isAbsolute(workspacePath)) throw new Error("workspacePath must be a non-empty repository-relative directory");
  const root = await realpath(repositoryPath);
  const candidate = resolve(root, workspacePath);
  const relativePath = relative(root, candidate);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error("workspacePath must stay inside the repository");
  const workspace = await realpath(candidate);
  const resolvedRelative = relative(root, workspace);
  if (resolvedRelative === ".." || resolvedRelative.startsWith(`..${sep}`) || isAbsolute(resolvedRelative)) throw new Error("workspacePath must not resolve outside the repository");
  return workspace;
}

function timeoutOption(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > DEFAULT_TIMEOUT_MS) throw new Error("timeoutMs must be an integer between 1 and 300000");
  return timeout;
}

async function invoke(args: string[], cwd: string, timeoutMs: number, runtime: GoModuleRuntime): Promise<GoRunnerResult> {
  const result = await (runtime.run ?? runGo)(args, cwd, timeoutMs);
  return { ...result, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Checks hashes of Go's downloaded module-cache contents; this does not verify publisher identity or provenance. */
export async function runGoModuleIntegrityCheck(
  options: { repositoryPath: string; workspacePath?: string; timeoutMs?: number },
  runtime: GoModuleRuntime = {},
): Promise<GoModuleIntegrityResult> {
  const cwd = await resolveWorkspace(options.repositoryPath, options.workspacePath);
  const timeoutMs = timeoutOption(options.timeoutMs);
  let result: GoRunnerResult;
  try { result = await invoke(["mod", "verify"], cwd, timeoutMs, runtime); }
  catch { return { passed: false, check: "module-cache-integrity", publisherVerification: "not-assessed", summary: "Go module cache verification could not be executed" }; }
  if (result.timedOut) return { passed: false, check: "module-cache-integrity", publisherVerification: "not-assessed", summary: "Go module cache verification timed out" };
  if (result.launchErrorCode) return { passed: false, check: "module-cache-integrity", publisherVerification: "not-assessed", summary: "Go executable is unavailable" };
  const passed = result.exitCode === 0 && /(?:^|\n)all modules verified(?:\r?\n|$)/u.test(result.stdout);
  return {
    passed,
    check: "module-cache-integrity",
    publisherVerification: "not-assessed",
    summary: passed ? "Go module cache contents verified" : "Go module cache verification failed or returned unrecognized output",
  };
}

function patterns(value: string | undefined): string[] { return value ? value.split(",").map((part) => part.trim()).filter(Boolean) : []; }

function proxyEntries(value: string | undefined): GoModulePrivacyResult["settings"]["proxies"] {
  if (!value) return [];
  const chunks = value.split(/([,|])/u);
  const entries: GoModulePrivacyResult["settings"]["proxies"] = [];
  for (let index = 0; index < chunks.length; index += 2) {
    const raw = (chunks[index] ?? "").trim();
    const delimiter = chunks[index + 1];
    const kind = raw === "direct" ? "direct" : raw === "off" ? "off" : /^https?:\/\//iu.test(raw) || /^file:\/\//iu.test(raw) ? "proxy" : "invalid";
    entries.push({ kind, fallback: delimiter === "|" ? "any-error" : delimiter === "," ? "404/410-only" : "none" });
  }
  return entries;
}

/** Inspects effective Go module privacy settings without returning raw patterns, URLs, or credentials. */
export async function inspectGoModulePrivacy(
  options: { repositoryPath: string; workspacePath?: string; timeoutMs?: number },
  runtime: GoModuleRuntime = {},
): Promise<GoModulePrivacyResult> {
  const cwd = await resolveWorkspace(options.repositoryPath, options.workspacePath);
  const timeoutMs = timeoutOption(options.timeoutMs);
  let result: GoRunnerResult;
  try { result = await invoke(["env", "-json", "GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOPROXY", "GOSUMDB"], cwd, timeoutMs, runtime); }
  catch { throw new Error("Go module privacy configuration could not be inspected"); }
  if (result.timedOut || result.launchErrorCode || result.exitCode !== 0) throw new Error("Go module privacy configuration could not be inspected");
  let env: GoEnv;
  try { env = JSON.parse(result.stdout) as GoEnv; }
  catch { throw new Error("Go returned malformed module privacy configuration"); }
  const expectedSettings = ["GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOPROXY", "GOSUMDB"] as const;
  if (!env || typeof env !== "object" || expectedSettings.some((key) => typeof env[key] !== "string") || Object.values(env).some((value) => value !== undefined && typeof value !== "string")) throw new Error("Go returned malformed module privacy configuration");
  const privatePatterns = patterns(env.GOPRIVATE);
  const proxyPatterns = patterns(env.GONOPROXY);
  const checksumPatterns = patterns(env.GONOSUMDB);
  const checksumDatabase = !env.GOSUMDB || env.GOSUMDB === "sum.golang.org" ? "default" : env.GOSUMDB === "off" ? "disabled" : "custom";
  const proxies = proxyEntries(env.GOPROXY);
  return {
    check: "module-privacy-configuration",
    settings: {
      privatePatternsConfigured: privatePatterns.length > 0,
      privatePatternCount: privatePatterns.length,
      proxyBypass: proxyPatterns.length ? "GONOPROXY" : privatePatterns.length ? "GOPRIVATE-default" : "none",
      checksumBypass: checksumPatterns.length ? "GONOSUMDB" : privatePatterns.length ? "GOPRIVATE-default" : "none",
      checksumDatabase,
      proxies,
    },
    summary: "Go module privacy configuration summarized; raw patterns, proxy endpoints, and credentials are not returned",
  };
}
