import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function conventionalCommitMessage(prompt: string, beadId?: string): string {
  const summary = prompt.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!summary) throw new Error("Feature prompt cannot be empty");
  const subject = summary.length > 68 ? `${summary.slice(0, 65).trimEnd()}...` : summary;
  return `feat: ${subject[0].toLowerCase()}${subject.slice(1)}${beadId ? ` (${beadId})` : ""}`;
}

export async function commitChanges(repositoryPath: string, prompt: string, beadId?: string): Promise<string> {
  const message = conventionalCommitMessage(prompt, beadId);
  await execFileAsync("git", ["-C", repositoryPath, "add", "-A"]);
  const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "status", "--porcelain"]);
  if (!stdout.trim()) throw new Error("Implementation produced no changes to commit");
  await execFileAsync("git", ["-C", repositoryPath, "commit", "-m", message]);
  return message;
}
