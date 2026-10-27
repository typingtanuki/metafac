import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_NPM_OUTPUT_BYTES = 8 * 1024 * 1024;
const NPM_TIMEOUT_MS = 180_000;

export type NpmCommandRunner = (args: string[], cwd: string) => Promise<{ stdout: string }>;

export const runNpm: NpmCommandRunner = async (args, cwd) => {
  try {
    const result = await execFileAsync("npm", args, {
      cwd,
      timeout: NPM_TIMEOUT_MS,
      maxBuffer: MAX_NPM_OUTPUT_BYTES,
      windowsHide: true,
      encoding: "utf8",
    });
    return { stdout: result.stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
    if (failure.code === "ENOENT") throw new Error("npm is required to manage Metafac plugins", { cause: error });
    if (failure.killed) throw new Error(`npm ${args[0] ?? "command"} timed out after ${NPM_TIMEOUT_MS}ms`, { cause: error });
    const status = typeof failure.code === "number" ? ` (exit ${failure.code})` : "";
    throw new Error(`npm ${args[0] ?? "command"} failed${status}; inspect npm's local log for details`, { cause: error });
  }
};
