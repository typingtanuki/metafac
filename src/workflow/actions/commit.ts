import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_ID, COMMIT_ID, TASK_TRACKER_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export function conventionalCommitMessage(prompt: string, beadId?: string): string {
  const summary = prompt.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!summary) throw new Error("Feature prompt cannot be empty");
  const subject = summary.length > 68 ? `${summary.slice(0, 65).trimEnd()}...` : summary;
  return `feat: ${subject[0].toLowerCase()}${subject.slice(1)}${beadId ? ` (${beadId})` : ""}`;
}

export const commitAction: Action<FactoryOptions> = {
  name: "Commit implementation",
  description: "Stages the generated changes and creates a Conventional Commit, including a Beads ID when available.",
  async execute(options) {
    const repositoryPath = requireRepositoryPath(options);
    const prompt = requireFeaturePrompt(options);
    const beadId = options.context.metadata.get(BEAD_ID);
    const taskId = options.context.metadata.get(TASK_TRACKER_ID);
    const message = conventionalCommitMessage(prompt, typeof beadId === "string" ? beadId : typeof taskId === "string" ? taskId : undefined);
    const previousCommitId = options.context.metadata.get(COMMIT_ID);
    if (typeof previousCommitId === "string") {
      await execFileAsync("git", ["-C", repositoryPath, "cat-file", "-e", `${previousCommitId}^{commit}`]);
      const { stdout: remainingChanges } = await execFileAsync("git", ["-C", repositoryPath, "status", "--porcelain"]);
      if (remainingChanges.trim()) throw new Error(`Run already recorded commit ${previousCommitId}, but repository changes remain; inspect them before recovering`);
      console.log(`Already committed: ${previousCommitId}`);
      return;
    }
    await execFileAsync("git", ["-C", repositoryPath, "add", "-A"]);
    const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "status", "--porcelain"]);
    if (!stdout.trim()) throw new Error("Implementation produced no changes to commit");
    await execFileAsync("git", ["-C", repositoryPath, "commit", "-m", message]);
    const { stdout: commitId } = await execFileAsync("git", ["-C", repositoryPath, "rev-parse", "HEAD"]);
    options.context.metadata.set(COMMIT_ID, commitId.trim());
    await checkpointWorkflowRun(options.context);
    console.log(`Committed: ${message}`);
  },
};
