import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const BEADS_ENABLED = "beadsEnabled";
export const BEAD_ID = "beadId";

export async function detectBeads(repositoryPath: string): Promise<boolean> {
  try {
    await execFileAsync("bd", ["-C", repositoryPath, "where", "--json"]);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    if (`${message}\n${stderr}`.includes("no beads project found")) return false;
    throw error;
  }
}

export async function createFeatureBead(repositoryPath: string, prompt: string): Promise<string> {
  const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
  const { stdout } = await execFileAsync("bd", [
    "-C", repositoryPath, "create", "--title", title, "--description", prompt, "--type", "feature", "--silent",
  ]);
  const id = stdout.trim();
  if (!id) throw new Error("Beads did not return the created issue ID");
  return id;
}

export async function closeFeatureBead(repositoryPath: string, id: string): Promise<void> {
  await execFileAsync("bd", [
    "-C", repositoryPath, "close", id, "--reason", "Implemented and committed by software factory",
  ]);
}
