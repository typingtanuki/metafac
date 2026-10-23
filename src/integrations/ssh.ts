import { execFile } from "node:child_process";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { resolve } from "node:path";
import type { Action, Check } from "../workflow/types.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 300_000;
const SSH_RESULT = "sshRemoteCommandResult";

export type SshTargetOptions = {
  host: string;
  username?: string;
  port?: number;
  timeoutMs?: number;
};

export type RemoteCommandOptions = SshTargetOptions & { command: string };
export type SshTransferOptions = SshTargetOptions & { localPath: string; remotePath: string };
export type RemoteCommandResult = { stdout: string; stderr: string };

type ValidatedTarget = { destination: string; port: number; timeoutMs: number };

function validateTarget(options: Partial<SshTargetOptions>): ValidatedTarget {
  const { host, username, port = 22, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (typeof host !== "string" || !(isIP(host) > 0 || /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(host))) {
    throw new Error("SSH host must be a valid IP address or host alias");
  }
  if (username !== undefined && (typeof username !== "string" || !/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(username))) {
    throw new Error("SSH username is invalid");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("SSH port must be between 1 and 65535");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`SSH timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  const address = isIP(host) === 6 ? `[${host}]` : host;
  return { destination: username ? `${username}@${address}` : address, port, timeoutMs };
}

function validateRemotePath(path: unknown): string {
  if (typeof path !== "string" || !/^\/(?:[A-Za-z0-9._-]+\/?)*$/.test(path) || path.split("/").includes("..")) {
    throw new Error("Remote path must be an absolute path without whitespace, shell metacharacters, or '..' segments");
  }
  return path;
}

function sshOptions(target: ValidatedTarget, scp = false): string[] {
  return [
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "ForwardAgent=no",
    "-o", "ClearAllForwardings=yes",
    "-o", `ConnectTimeout=${Math.ceil(target.timeoutMs / 1000)}`,
    "-o", "ServerAliveInterval=5",
    "-o", "ServerAliveCountMax=2",
    scp ? "-P" : "-p",
    String(target.port),
  ];
}

async function invoke(binary: "ssh" | "scp", args: string[], timeoutMs: number, operation: string): Promise<RemoteCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
    return { stdout, stderr };
  } catch (error) {
    const details: { code?: unknown; killed?: boolean } = error && typeof error === "object" ? error as NodeJS.ErrnoException & { killed?: boolean } : {};
    const reason = details.killed ? "timeout" : details.code;
    throw new Error(`${operation} failed${reason === undefined ? "" : ` (${reason})`}`);
  }
}

export async function executeRemoteCommand(options: Partial<RemoteCommandOptions>): Promise<RemoteCommandResult> {
  if (typeof options.command !== "string" || !options.command.trim() || options.command.includes("\0")) {
    throw new Error("Remote command is required");
  }
  const target = validateTarget(options);
  return invoke("ssh", ["-T", ...sshOptions(target), target.destination, options.command], target.timeoutMs, "SSH command");
}

export async function checkSshReadiness(options: Partial<SshTargetOptions>): Promise<void> {
  const target = validateTarget(options);
  await invoke("ssh", ["-T", ...sshOptions(target), target.destination, "true"], target.timeoutMs, "SSH readiness check");
}

function scpPaths(options: Partial<SshTransferOptions>, target: ValidatedTarget): { localPath: string; remotePath: string } {
  if (typeof options.localPath !== "string" || !options.localPath.trim()) throw new Error("Local path is required");
  const localPath = resolve(options.localPath);
  const remotePath = validateRemotePath(options.remotePath);
  return { localPath, remotePath: `${target.destination}:${remotePath}` };
}

export async function copyFileToRemote(options: Partial<SshTransferOptions>): Promise<void> {
  const target = validateTarget(options);
  const paths = scpPaths(options, target);
  await invoke("scp", ["-B", ...sshOptions(target, true), paths.localPath, paths.remotePath], target.timeoutMs, "SSH upload");
}

export async function copyFileFromRemote(options: Partial<SshTransferOptions>): Promise<void> {
  const target = validateTarget(options);
  const paths = scpPaths(options, target);
  await invoke("scp", ["-B", ...sshOptions(target, true), paths.remotePath, paths.localPath], target.timeoutMs, "SSH download");
}

export const sshReadinessCheck: Check<SshTargetOptions> = {
  name: "SSH host is ready",
  description: "Verifies a batch-mode SSH connection using strict host-key checks and existing SSH configuration or agent credentials.",
  async check(options) {
    try {
      await checkSshReadiness(options);
      return true;
    } catch (error) {
      return error instanceof Error ? error.message : "SSH readiness check failed";
    }
  },
};

export const runRemoteCommandAction: Action<RemoteCommandOptions> = {
  name: "Run remote command",
  description: "Runs an explicit command on a declared SSH host without logging its output or credentials.",
  async execute(options) {
    const result = await executeRemoteCommand(options);
    options.context.metadata.set(SSH_RESULT, result);
  },
};

export const copyFileToRemoteAction: Action<SshTransferOptions> = {
  name: "Copy file to remote host",
  description: "Uploads a local file to an absolute, validated path on a declared SSH host.",
  execute: copyFileToRemote,
};

export const copyFileFromRemoteAction: Action<SshTransferOptions> = {
  name: "Copy file from remote host",
  description: "Downloads a file from an absolute, validated path on a declared SSH host.",
  execute: copyFileFromRemote,
};
