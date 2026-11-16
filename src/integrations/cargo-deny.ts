import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

export const CARGO_DENY_CHECKS = ["licenses", "sources", "bans", "advisories"] as const;
export const DEFAULT_CARGO_DENY_TIMEOUT_MS = 120_000;
export const MAX_CARGO_DENY_TIMEOUT_MS = 300_000;
export type CargoDenyCheck = (typeof CARGO_DENY_CHECKS)[number];
export type CargoDenyOptions = {
  repositoryPath: string;
  checks: readonly CargoDenyCheck[];
  manifestPath?: string;
  configPath?: string;
  timeoutMs?: number;
};
export type CargoDenyCommand = { file: "cargo"; args: string[]; checks: CargoDenyCheck[]; manifestPath: string; configPath: string; cwd: string; timeoutMs: number };
export type CargoDenyRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };
export type CargoDenyResult = {
  checks: CargoDenyCheck[];
  manifestPath: string;
  configPath: string;
  args: string[];
  exitCode: number | null;
  passed: boolean;
  summary: string;
  failure?: string;
  timedOut?: boolean;
  outputFile?: string;
  lineCount?: number;
};

type ValidatedOptions = { repositoryPath: string; checks: CargoDenyCheck[]; manifestPath: string; timeoutMs: number };

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function validate(options: CargoDenyOptions): ValidatedOptions {
  if (typeof options.repositoryPath !== "string" || !options.repositoryPath.trim() || options.repositoryPath.includes("\0")) {
    throw new Error("Cargo Deny repository path is required and cannot contain NUL characters");
  }
  if (!Array.isArray(options.checks) || options.checks.length === 0 || options.checks.some((check) => !CARGO_DENY_CHECKS.includes(check))) {
    throw new Error(`Select one or more Cargo Deny checks: ${CARGO_DENY_CHECKS.join(", ")}`);
  }
  if (new Set(options.checks).size !== options.checks.length) throw new Error("Cargo Deny checks must not contain duplicates");
  const manifestPath = options.manifestPath ?? "Cargo.toml";
  if (typeof manifestPath !== "string" || !manifestPath.trim() || manifestPath.includes("\0") || isAbsolute(manifestPath) || basename(manifestPath) !== "Cargo.toml") {
    throw new Error("manifestPath must be a repository-relative Cargo.toml path");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_CARGO_DENY_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_CARGO_DENY_TIMEOUT_MS) {
    throw new Error(`Cargo Deny timeout must be between 1000 and ${MAX_CARGO_DENY_TIMEOUT_MS} milliseconds`);
  }
  return { repositoryPath: resolve(options.repositoryPath), checks: [...options.checks], manifestPath, timeoutMs };
}

async function repositoryFile(root: string, path: string, label: string): Promise<string> {
  const candidate = resolve(root, path);
  if (!isWithin(root, candidate)) throw new Error(`${label} must stay inside the repository`);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(candidate);
  } catch {
    throw new Error(`${label} is missing or unreadable: ${candidate}`);
  }
  if (!info.isFile()) throw new Error(`${label} must be a regular file inside the repository`);
  const canonical = await realpath(candidate);
  if (!isWithin(root, canonical)) throw new Error(`${label} must resolve inside the repository`);
  return canonical;
}

async function findDenyConfig(root: string, manifestPath: string, requestedPath?: string): Promise<string> {
  if (requestedPath !== undefined) {
    if (typeof requestedPath !== "string" || !requestedPath.trim() || requestedPath.includes("\0") || isAbsolute(requestedPath) || !/\.toml$/iu.test(requestedPath)) {
      throw new Error("configPath must be a repository-relative TOML file path");
    }
    return repositoryFile(root, requestedPath, "Cargo Deny config");
  }
  const configNames = ["deny.toml", ".deny.toml", join(".cargo", "deny.toml"), join(".config", "deny.toml")];
  let directory = dirname(manifestPath);
  while (isWithin(root, directory)) {
    for (const name of configNames) {
      const candidate = join(directory, name);
      try {
        await lstat(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      return repositoryFile(root, candidate, "Cargo Deny config");
    }
    if (directory === root) break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error("Cargo Deny config was not found inside the repository; add deny.toml or pass configPath");
}

export async function createCargoDenyCommand(options: CargoDenyOptions): Promise<CargoDenyCommand> {
  const validated = validate(options);
  const root = await realpath(validated.repositoryPath);
  const manifestPath = await repositoryFile(root, validated.manifestPath, "Cargo manifest");
  const configPath = await findDenyConfig(root, manifestPath, options.configPath);
  return {
    file: "cargo",
    args: [
      "deny",
      "--manifest-path", manifestPath,
      "--config", configPath,
      "--workspace",
      "--locked",
      "--color", "never",
      "check",
      ...validated.checks,
    ],
    checks: validated.checks,
    manifestPath,
    configPath,
    cwd: root,
    timeoutMs: validated.timeoutMs,
  };

}
function outputText(result: CommandOutput): string {
  return [result.stdout, result.stderr, ...(result.tail ?? [])].filter((part): part is string => typeof part === "string").join("\n");
}

function missingCargoDeny(output: string): boolean {
  return /(?:no such command\s*:?\s*(?:`deny`|'deny'|"deny"|deny)|could not find `cargo-deny`)/iu.test(output);
}

/** Runs only the explicitly selected cargo-deny checks with a pinned config and lockfile. */
export async function runCargoDenyChecks(options: CargoDenyOptions, runtime: CargoDenyRuntime = {}): Promise<CargoDenyResult> {
  const command = await createCargoDenyCommand(options);
  let result: CommandOutput;
  try {
    result = await (runtime.run ?? runLoggedCommand)({
      file: command.file,
      args: command.args,
      cwd: command.cwd,
      timeoutMs: command.timeoutMs,
      tailLines: 30,
      printTail: false,
    });
  } catch (error) {
    const failure = `Cargo Deny command runner failed: ${error instanceof Error ? error.message : String(error)}`;
    return {
      checks: command.checks,
      manifestPath: command.manifestPath,
      configPath: command.configPath,
      args: command.args,
      exitCode: null,
      passed: false,
      summary: failure,
      failure,
    };
  }
  const timeoutMs = command.timeoutMs;
  const text = outputText(result);
  const missingTool = result.launchErrorCode === "ENOENT" || missingCargoDeny(text);
  const failure = result.timedOut
    ? `Cargo Deny timed out after ${timeoutMs} ms${fullOutputReference(result)}`
    : missingTool
      ? `cargo-deny is not installed; install the cargo-deny Cargo subcommand${fullOutputReference(result)}`
      : result.launchErrorCode
        ? `Cargo Deny could not be launched (${result.launchErrorCode})${fullOutputReference(result)}`
        : result.exitCode !== 0
          ? `Cargo Deny checks failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`
          : undefined;
  const passed = !failure;
  return {
    checks: command.checks,
    manifestPath: command.manifestPath,
    configPath: command.configPath,
    args: command.args,
    exitCode: result.launchErrorCode ? null : result.exitCode,
    passed,
    summary: passed ? `Cargo Deny checks passed: ${command.checks.join(", ")}` : failure ?? "Cargo Deny checks did not pass",
    ...(failure ? { failure } : {}),
    ...(result.timedOut ? { timedOut: true } : {}),
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}
