import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandRunResult } from "../integrations/command-output.js";
import { fullOutputReference, processDiagnostics } from "../integrations/process-diagnostics.js";
import { workingTreeFingerprint } from "../integrations/source-snapshot.js";

const MAX_TIMEOUT_MS = 300_000;
export type BugReproductionOptions = { repositoryPath: string; probePath: string; executable: string; args: string[]; expectedFailure: string; timeoutMs?: number };
export type BugReproductionResult = Readonly<{
  outcome: "reproduced" | "not-reproduced" | "blocked" | "invalidated";
  probePath: string;
  probeSha256: string;
  sourceFingerprint: string;
  sourceStable: boolean;
  exitCode?: number;
  timedOut: boolean;
  outputFile?: string;
  lineCount?: number;
  summary: string;
  requiresReview: boolean;
}>;
export type BugReproductionRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };

async function probeDigest(root: string, path: string): Promise<{ path: string; digest: string }> {
  if (!path || isAbsolute(path) || path.split(/[\\/]/u).includes("..")) throw new Error("Probe path must be repository-relative");
  const absolutePath = resolve(root, path);
  const actualPath = await realpath(absolutePath);
  const pathFromRoot = relative(root, actualPath);
  if (!pathFromRoot || pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) throw new Error("Probe must resolve to a file inside the repository");
  const content = await readFile(actualPath);
  return { path: pathFromRoot, digest: createHash("sha256").update(content).digest("hex") };
}

/** Runs a caller-authored reproduction probe without a shell and binds its result to unchanged source/probe bytes. */
export async function runBugReproduction(options: BugReproductionOptions, runtime: BugReproductionRuntime = {}): Promise<BugReproductionResult> {
  const root = resolve(options.repositoryPath);
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error(`Reproduction timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  if (!options.executable?.trim() || options.executable.includes("\0") || !Array.isArray(options.args) || options.args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) throw new Error("Reproduction command must use an executable and NUL-free argument array");
  if (!options.expectedFailure?.trim() || options.expectedFailure.length > 500) throw new Error("Expected failure signature must be between 1 and 500 characters");
  const before = await workingTreeFingerprint(root);
  const probeBefore = await probeDigest(root, options.probePath);
  const command = await (runtime.run ?? ((file, args, cwd, timeout) => runLoggedCommand({ file, args, cwd, timeoutMs: timeout, printTail: false })))(options.executable, options.args, root, timeoutMs);
  const probeAfter = await probeDigest(root, options.probePath);
  let sourceStable = false;
  try { sourceStable = before === await workingTreeFingerprint(root); } catch { sourceStable = false; }
  const probeStable = probeBefore.digest === probeAfter.digest && probeBefore.path === probeAfter.path;
  const invalidated = !sourceStable || !probeStable;
  const timedOut = command.timedOut === true;
  const blocked = timedOut || Boolean(command.launchErrorCode);
  const output = [command.stdout, command.stderr, ...(command.tail ?? [])].filter(Boolean).join("\n");
  const matchedFailure = command.exitCode !== 0 && output.includes(options.expectedFailure);
  const outcome = invalidated ? "invalidated" : blocked ? "blocked" : matchedFailure ? "reproduced" : "not-reproduced";
  const summary = outcome === "reproduced"
    ? `Probe reproduced the expected failure${fullOutputReference(command)}`
    : outcome === "not-reproduced"
      ? `Probe did not produce the expected failure signature${fullOutputReference(command)}`
      : outcome === "blocked"
        ? `Probe could not run reliably${processDiagnostics(command)}${fullOutputReference(command)}`
        : "Probe or source changed during execution; reproduction evidence is invalid";
  return Object.freeze({
    outcome,
    probePath: probeBefore.path,
    probeSha256: probeBefore.digest,
    sourceFingerprint: before,
    sourceStable,
    ...(Number.isInteger(command.exitCode) ? { exitCode: command.exitCode } : {}),
    timedOut,
    ...(command.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {}),
    summary,
    requiresReview: outcome !== "reproduced",
  });
}
