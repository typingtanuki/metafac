import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function assertCleanRepository(repositoryPath: string): Promise<void> {
  await execFileAsync("git", ["-C", repositoryPath, "rev-parse", "--show-toplevel"]);
  const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "status", "--porcelain"]);
  if (stdout.trim()) throw new Error(`Repository has uncommitted changes: ${repositoryPath}`);
}
