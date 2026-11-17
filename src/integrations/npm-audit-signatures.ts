import { resolve } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 300_000;

export type NpmAuditSignaturesOptions = { projectPath: string; timeoutMs?: number; tailLines?: number };
export type NpmAuditSignaturesRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };
export type NpmAuditSignaturesResult = {
  check: "registry-signatures-and-provenance";
  passed: boolean;
  exitCode: number;
  outputFile: string;
  lineCount: number;
  timedOut: boolean;
};

function command(): Pick<CommandOutputOptions, "file" | "args"> {
  if (process.platform === "win32") {
    return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", '"npm.cmd audit signatures"'] };
  }
  return { file: "npm", args: ["audit", "signatures"] };
}

/** Verifies package registry signatures and provenance attestations using npm's own trust roots. */
export async function runNpmAuditSignatures(
  options: NpmAuditSignaturesOptions,
  runtime: NpmAuditSignaturesRuntime = {},
): Promise<NpmAuditSignaturesResult> {
  if (!options.projectPath?.trim()) throw new Error("npm project path is required");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`npm audit signatures timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  const tailLines = options.tailLines ?? 30;
  if (!Number.isInteger(tailLines) || tailLines < 0) throw new Error("npm audit signatures tail line count must be a non-negative integer");

  const result = await (runtime.run ?? runLoggedCommand)({
    ...command(),
    cwd: resolve(options.projectPath),
    timeoutMs,
    tailLines,
  });
  return {
    check: "registry-signatures-and-provenance",
    passed: result.exitCode === 0 && !result.timedOut && !result.launchErrorCode,
    exitCode: result.exitCode,
    outputFile: result.outputFile,
    lineCount: result.lineCount,
    timedOut: result.timedOut ?? false,
  };
}
