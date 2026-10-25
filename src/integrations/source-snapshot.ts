import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 60_000;

export async function workingTreeFingerprint(repositoryPath: string): Promise<string> {
  if (!repositoryPath?.trim()) throw new Error("Repository path is required to fingerprint source");
  const root = resolve(repositoryPath);
  const directory = await mkdtemp(join(tmpdir(), "software-factory-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(directory, "index") };
  const options = { cwd: root, env, timeout: GIT_TIMEOUT_MS, windowsHide: true };
  try {
    const { stdout: head } = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], options);
    await execFileAsync("git", ["read-tree", head.trim()], options);
    await execFileAsync("git", ["add", "-A"], options);
    const { stdout: tree } = await execFileAsync("git", ["write-tree"], options);
    return `${head.trim()}:${tree.trim()}`;
  } catch {
    throw new Error("Could not fingerprint the target repository source tree");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
