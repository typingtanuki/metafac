import type { Action } from "../types.js";
import { commitReviewedChanges } from "../../integrations/git-repository.js";
import { BEAD_ID, COMMIT_ID, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, TASK_TRACKER_ID, VALIDATED_SOURCE } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";


export function conventionalCommitMessage(prompt: string, beadId?: string): string {
  const summary = prompt.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!summary) throw new Error("Feature prompt cannot be empty");
  const subject = summary.length > 68 ? `${summary.slice(0, 65).trimEnd()}...` : summary;
  return `feat: ${subject[0].toLowerCase()}${subject.slice(1)}${beadId ? ` (${beadId})` : ""}`;
}

export const commitAction: Action<FactoryOptions> = {
  name: "Commit implementation",
  description: "Stages the generated changes and creates a Conventional Commit, including a Beads ID when available. Set commitPaths to limit staged files.",
  async execute(options) {
    const repositoryPath = requireRepositoryPath(options);
    const prompt = requireFeaturePrompt(options);
    const beadId = options.context.metadata.get(BEAD_ID);
    const taskId = options.context.metadata.get(TASK_TRACKER_ID);
    const message = conventionalCommitMessage(prompt, typeof beadId === "string" ? beadId : typeof taskId === "string" ? taskId : undefined);
    const previousCommitId = options.context.metadata.get(COMMIT_ID);
    if (typeof previousCommitId === "string") {
      await commitReviewedChanges({ repositoryPath, message, previousCommitId, paths: options.commitPaths });
      console.log(`Already committed: ${previousCommitId}`);
      return;
    }
    const expectedSource = options.context.metadata.get(VALIDATED_SOURCE);
    if (typeof expectedSource !== "string" ||
        options.context.metadata.get(QUALITY_REVIEW_SOURCE) !== expectedSource ||
        options.context.metadata.get(REQUEST_REVIEW_SOURCE) !== expectedSource) {
      throw new Error("Source changed since review or validation; repeat both reviews and project checks before committing");
    }
    const result = await commitReviewedChanges({ repositoryPath, message, expectedSource, paths: options.commitPaths });
    options.context.metadata.set(COMMIT_ID, result.commitId);
    await checkpointWorkflowRun(options.context);
    console.log(`Committed: ${message}`);
  },
};
