import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
export type ContainerProvider = "docker" | "podman";
export type ContainerCheckOptions = { repositoryPath: string; image: string; command: string[]; provider?: ContainerProvider; timeoutMs?: number };
export type ContainerCheckResult = { provider: ContainerProvider; passed: boolean; exitCode: number; summary: string; outputFile?: string; lineCount?: number };
export type ContainerRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
type ContainerConfig = { containerCheck?: { provider?: unknown; image?: unknown; command?: unknown } };

async function configuredOptions(repositoryPath: string): Promise<Omit<ContainerCheckOptions, "repositoryPath"> | undefined> {
  let value: unknown;
  try { value = JSON.parse(await readFile(join(resolve(repositoryPath), ".software-factory.json"), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Could not read .software-factory.json container check configuration");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(".software-factory.json must contain an object");
  const config = value as ContainerConfig;
  if (config.containerCheck === undefined) return undefined;
  if (!config.containerCheck || typeof config.containerCheck !== "object" || Array.isArray(config.containerCheck)) {
    throw new Error("containerCheck configuration must be an object");
  }
  const { provider, image, command } = config.containerCheck;
  if (provider !== undefined && provider !== "docker" && provider !== "podman") throw new Error("containerCheck.provider must be 'docker' or 'podman'");
  if (typeof image !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,254}$/.test(image)) throw new Error("containerCheck.image must be a valid image reference");
  if (!Array.isArray(command) || command.length < 1 || command.length > 64 ||
      !command.every((argument) => typeof argument === "string" && argument.length > 0 && argument.length <= 2048 && !argument.includes("\0"))) {
    throw new Error("containerCheck.command must be an array of 1 to 64 non-empty argument strings");
  }
  return { ...(provider && { provider }), image, command } as Omit<ContainerCheckOptions, "repositoryPath">;
}

async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("Container check timed out");
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}

function validate(options: ContainerCheckOptions) {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
  if (typeof options.image !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,254}$/.test(options.image)) throw new Error("Container image must be a valid image reference");
  if (!Array.isArray(options.command) || options.command.length < 1 || options.command.length > 64 ||
      !options.command.every((argument) => typeof argument === "string" && argument.length > 0 && argument.length <= 2048 && !argument.includes("\0"))) {
    throw new Error("Container command must be an array of 1 to 64 non-empty argument strings");
  }
  if (options.provider !== undefined && options.provider !== "docker" && options.provider !== "podman") throw new Error("Container provider must be 'docker' or 'podman'");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error(`Container check timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  const root = resolve(options.repositoryPath);
  if (root.includes(",")) throw new Error("Container checks do not support repository paths containing commas");
  const source = root.replaceAll("\\", "/");
  return { root, source, timeoutMs };
}

async function detectProvider(root: string, timeoutMs: number, runner: NonNullable<ContainerRuntime["run"]>): Promise<ContainerProvider> {
  for (const provider of ["docker", "podman"] as const) {
    try {
      if ((await runner(provider, ["version"], root, Math.min(timeoutMs, 10_000))).exitCode === 0) return provider;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof Error && /is not installed/.test(error.message))) throw error;
    }
  }
  throw new Error("Neither Docker nor Podman is installed and available");
}

export async function runContainerCheck(options: ContainerCheckOptions, runtime: ContainerRuntime = {}): Promise<ContainerCheckResult> {
  const { root, source, timeoutMs } = validate(options);
  const provider = options.provider ?? await detectProvider(root, timeoutMs, runtime.run ?? run);
  const args = ["run", "--rm", "--mount", `type=bind,source=${source},target=/workspace`, "--workdir", "/workspace", options.image, ...options.command];
  const result = runtime.run
    ? await runtime.run(provider, args, root, timeoutMs)
    : await runLoggedCommand({ file: provider, args, cwd: root, timeoutMs, tailLines: 30, printTail: false });
  if (result.timedOut) throw new Error(`Container check timed out${fullOutputReference(result)}`);
  if (result.launchErrorCode === "ENOENT") throw new Error(`${provider} is not installed${fullOutputReference(result)}`);
  const passed = result.exitCode === 0;
  return {
    provider,
    passed,
    exitCode: result.exitCode,
    summary: passed
      ? `${provider} container check passed${fullOutputReference(result)}`
      : `${provider} container check failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}

export async function runConfiguredContainerCheck(repositoryPath: string, runtime: ContainerRuntime = {}): Promise<ContainerCheckResult | undefined> {
  const options = await configuredOptions(repositoryPath);
  return options ? runContainerCheck({ ...options, repositoryPath }, runtime) : undefined;
}
