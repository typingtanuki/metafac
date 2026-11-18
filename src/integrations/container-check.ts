import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
export type ContainerProvider = "docker" | "podman";
export type ContainerMount = { source: string; target: string; readOnly?: boolean };
export type ContainerIsolationOptions = {
  network?: "none" | "bridge";
  memoryMb?: number;
  cpuCount?: number;
  pidsLimit?: number;
  mounts?: ContainerMount[];
  environmentCredentials?: string[];
  workspaceWritable?: boolean;
};
export type ContainerCheckOptions = { repositoryPath: string; image: string; command: string[]; provider?: ContainerProvider; timeoutMs?: number; isolation?: ContainerIsolationOptions };
export type ContainerCheckResult = { provider: ContainerProvider; passed: boolean; exitCode: number; summary: string; outputFile?: string; lineCount?: number };
export type ContainerRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
type ContainerConfig = { containerCheck?: { provider?: unknown; image?: unknown; command?: unknown; isolation?: unknown } };

function parseIsolation(value: unknown): ContainerIsolationOptions | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("containerCheck.isolation must be an object");
  const config = value as Record<string, unknown>;
  const allowed = new Set(["network", "memoryMb", "cpuCount", "pidsLimit", "mounts", "environmentCredentials", "workspaceWritable"]);
  if (Object.keys(config).some((key) => !allowed.has(key))) throw new Error("containerCheck.isolation contains an unsupported option");
  const network = config.network ?? "none";
  if (network !== "none" && network !== "bridge") throw new Error("containerCheck.isolation.network must be 'none' or 'bridge'");
  const workspaceWritable = config.workspaceWritable ?? false;
  if (typeof workspaceWritable !== "boolean") throw new Error("containerCheck.isolation.workspaceWritable must be boolean");
  const memoryMb = config.memoryMb ?? 2048;
  if (typeof memoryMb !== "number" || !Number.isInteger(memoryMb) || memoryMb < 64 || memoryMb > 65_536) {
    throw new Error("containerCheck.isolation.memoryMb must be an integer between 64 and 65536");
  }
  const cpuCount = config.cpuCount ?? 2;
  if (typeof cpuCount !== "number" || !Number.isFinite(cpuCount) || cpuCount < 0.1 || cpuCount > 16) {
    throw new Error("containerCheck.isolation.cpuCount must be between 0.1 and 16");
  }
  const pidsLimit = config.pidsLimit ?? 256;
  if (typeof pidsLimit !== "number" || !Number.isInteger(pidsLimit) || pidsLimit < 16 || pidsLimit > 4096) {
    throw new Error("containerCheck.isolation.pidsLimit must be an integer between 16 and 4096");
  }
  const mountsValue = config.mounts ?? [];
  if (!Array.isArray(mountsValue) || mountsValue.length > 32) throw new Error("containerCheck.isolation.mounts must contain at most 32 mount objects");
  const targets = new Set<string>();
  const mounts = mountsValue.map((mount): ContainerMount => {
    if (!mount || typeof mount !== "object" || Array.isArray(mount)) throw new Error("containerCheck.isolation.mounts entries must be objects");
    const entry = mount as Record<string, unknown>;
    if (Object.keys(entry).some((key) => !["source", "target", "readOnly"].includes(key))) {
      throw new Error("containerCheck.isolation.mounts entries support only source, target, and readOnly");
    }
    const { source, target, readOnly } = entry;
    if (typeof source !== "string" || !source.trim() || source.length > 1024 || isAbsolute(source) || source.includes(",") || source.includes("\0")) {
      throw new Error("containerCheck.isolation mount source must be a repository-relative path without commas");
    }
    if (typeof target !== "string" || target.length > 256 || !posix.isAbsolute(target) || target === "/" ||
        target !== posix.normalize(target) || target.includes(",") || !target.startsWith("/workspace/")) {
      throw new Error("containerCheck.isolation mount target must be a normalized path under /workspace");
    }
    if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error("containerCheck.isolation mount readOnly must be boolean");
    if (targets.has(target)) throw new Error(`containerCheck.isolation has duplicate mount target ${target}`);
    targets.add(target);
    return { source, target, readOnly: readOnly ?? true };
  });
  const credentialsValue = config.environmentCredentials ?? [];
  if (!Array.isArray(credentialsValue) || credentialsValue.length > 32 ||
      !credentialsValue.every((name) => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name))) {
    throw new Error("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names");
  }
  if (new Set(credentialsValue).size !== credentialsValue.length) throw new Error("containerCheck.isolation.environmentCredentials must be unique");
  return { network, memoryMb, cpuCount, pidsLimit, mounts, environmentCredentials: credentialsValue as string[], workspaceWritable };
}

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
  const isolation = parseIsolation(config.containerCheck.isolation);
  return { ...(provider && { provider }), image, command, ...(isolation && { isolation }) } as Omit<ContainerCheckOptions, "repositoryPath">;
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
  const isolation = parseIsolation(options.isolation);
  for (const name of isolation?.environmentCredentials ?? []) {
    if (process.env[name] === undefined) throw new Error(`Container credential environment variable ${name} is not set`);
  }
  return { root, timeoutMs, isolation };
}

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

async function runArguments(root: string, options: ContainerCheckOptions, isolation: ContainerIsolationOptions | undefined): Promise<string[]> {
  const args = ["run", "--rm"];
  if (!isolation) {
    args.push("--mount", `type=bind,source=${root.replaceAll("\\", "/")},target=/workspace`);
  } else {
    const workspace = await realpath(root);
    args.push(
      "--network", isolation.network ?? "none",
      "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--pids-limit", String(isolation.pidsLimit ?? 256),
      "--memory", `${isolation.memoryMb ?? 2048}m`,
      "--cpus", String(isolation.cpuCount ?? 2),
      "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
      "--mount", `type=bind,source=${workspace.replaceAll("\\", "/")},target=/workspace${isolation.workspaceWritable ? "" : ",readonly"}`,
    );
    for (const mount of isolation.mounts ?? []) {
      const unresolvedSource = resolve(workspace, mount.source);
      if (!isWithin(workspace, unresolvedSource)) throw new Error(`Container mount source escapes repository root: ${mount.source}`);
      const source = await realpath(unresolvedSource);
      if (source === workspace || !isWithin(workspace, source)) throw new Error(`Container mount source escapes repository root or repeats its root: ${mount.source}`);
      if (source.includes(",")) throw new Error("Container mount source paths cannot contain commas");
      args.push("--mount", `type=bind,source=${source.replaceAll("\\", "/")},target=${mount.target}${mount.readOnly ? ",readonly" : ""}`);
    }
    for (const name of isolation.environmentCredentials ?? []) args.push("--env", name);
  }
  args.push("--workdir", "/workspace", options.image, ...options.command);
  return args;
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
  const { root, timeoutMs, isolation } = validate(options);
  const provider = options.provider ?? await detectProvider(root, timeoutMs, runtime.run ?? run);
  const args = await runArguments(root, options, isolation);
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
