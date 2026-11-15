import { spawn } from "node:child_process";
import { appendFile, mkdtemp, open } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export type CommandOutputOptions = {
  file: string;
  args: readonly string[];
  cwd: string;
  tailLines?: number;
  timeoutMs?: number;
  printTail?: boolean;
};

export type CommandRunResult = {
  exitCode: number;
  outputFile?: string;
  lineCount?: number;
  tail?: readonly string[];
  timedOut?: boolean;
  launchErrorCode?: string;
  stdout?: string;
  stderr?: string;
};

export type CommandOutput = CommandRunResult & {
  outputFile: string;
  lineCount: number;
  tail: string[];
  timedOut?: boolean;
};

const DEFAULT_TAIL_LINES = 30;
const FORCE_KILL_DELAY_MS = 1_000;

function validate(options: CommandOutputOptions): { file: string; args: string[]; cwd: string; tailLines: number; timeoutMs?: number; printTail: boolean } {
  if (!options.file?.trim() || options.file.includes("\0")) throw new Error("Command executable is required");
  if (!Array.isArray(options.args) || options.args.some((argument) => typeof argument !== "string" || argument.includes("\0"))) {
    throw new Error("Command arguments must be strings without NUL characters");
  }
  if (!options.cwd?.trim() || options.cwd.includes("\0")) throw new Error("Command working directory is required");
  const tailLines = options.tailLines ?? DEFAULT_TAIL_LINES;
  if (!Number.isInteger(tailLines) || tailLines < 0) throw new Error("Command output tail line count must be a non-negative integer");
  if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1)) {
    throw new Error("Command timeout must be a positive integer");
  }
  return {
    file: options.file,
    args: [...options.args],
    cwd: resolve(options.cwd),
    tailLines,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    printTail: options.printTail ?? true,
  };
}

async function readTail(path: string, tailLines: number): Promise<{ lineCount: number; tail: string[] }> {
  const input = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const tail: string[] = [];
  let lineCount = 0;
  for await (const line of lines) {
    lineCount++;
    if (tailLines === 0) continue;
    tail.push(line);
    if (tail.length > tailLines) tail.shift();
  }
  return { lineCount, tail };
}

/** Runs without a shell and stores combined stdout/stderr in a retained temporary log. */
export async function runLoggedCommand(options: CommandOutputOptions): Promise<CommandOutput> {
  const command = validate(options);
  const outputDirectory = await mkdtemp(join(tmpdir(), "metafac-command-"));
  const outputFile = join(outputDirectory, "output.log");
  const outputHandle = await open(outputFile, "wx");
  let exitCode = 127;
  let launchError: NodeJS.ErrnoException | undefined;
  let timedOut = false;
  let forceKillTimeout: NodeJS.Timeout | undefined;

  try {
    const child = spawn(command.file, command.args, {
      cwd: command.cwd,
      stdio: ["ignore", outputHandle.fd, outputHandle.fd],
      windowsHide: true,
    });
    const timeout = command.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      child.kill();
      forceKillTimeout = setTimeout(() => child.kill("SIGKILL"), FORCE_KILL_DELAY_MS);
    }, command.timeoutMs);
    const completion = new Promise<number>((resolveExit) => {
      child.once("error", (error) => { launchError = error as NodeJS.ErrnoException; });
      child.once("close", (code) => resolveExit(code ?? (launchError ? 127 : 1)));
    });
    exitCode = await completion;
    if (timeout) clearTimeout(timeout);
    if (forceKillTimeout) clearTimeout(forceKillTimeout);
  } catch (error) {
    launchError = error instanceof Error ? error as NodeJS.ErrnoException : new Error(String(error));
  } finally {
    await outputHandle.close();
  }

  if (launchError) {
    await appendFile(outputFile, `Could not start ${command.file}: ${launchError.message}\n`, "utf8");
    exitCode = launchError.code === "ENOENT" ? 127 : 1;
  }
  if (timedOut) {
    await appendFile(outputFile, `Command timed out after ${command.timeoutMs} ms\n`, "utf8");
    exitCode = 124;
  }

  const { lineCount, tail } = await readTail(outputFile, command.tailLines);
  const result: CommandOutput = {
    exitCode,
    outputFile,
    lineCount,
    tail,
    timedOut,
    ...(launchError?.code === undefined ? {} : { launchErrorCode: String(launchError.code) }),
  };
  const output = command.printTail && tail.length ? `${tail.join("\n")}\n` : "";
  process.stdout.write(`${output}Full output: ${outputFile} (${lineCount} lines). Exit code: ${exitCode}\n`);
  return result;
}
