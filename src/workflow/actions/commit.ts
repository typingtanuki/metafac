import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { commitReviewedChanges } from "../../integrations/git-repository.js";
import { BEAD_ID, COMMIT_ID, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, TASK_TRACKER_ID, VALIDATED_SOURCE } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import type { FactoryOptions } from "../steps/types.js";


export function conventionalCommitMessage(prompt: string, beadId?: string): string {
  const summary = prompt.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!summary) throw new Error("Feature prompt cannot be empty");
  const subject = summary.length > 68 ? `${summary.slice(0, 65).trimEnd()}...` : summary;
  return `feat: ${subject[0].toLowerCase()}${subject.slice(1)}${beadId ? ` (${beadId})` : ""}`;
}

const inputSchema = z.object({
  prompt: z.string().describe("Feature request used to describe the implementation commit.").optional(),
  repositoryPath: z.string().describe("Local filesystem path to the repository containing the changes.").optional(),
  commitPaths: z.array(z.string().describe("Repository-relative path to stage and commit.")).describe("Repository-relative paths to stage and commit.").optional(),
}).describe("Optional inputs controlling the repository and files included in the implementation commit.");
const contextSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path to the repository.").optional(),
  featurePrompt: z.string().describe("Original feature request text.").optional(),
  [BEAD_ID]: z.string().describe("Associated Beads issue identifier.").optional(),
  [TASK_TRACKER_ID]: z.string().describe("Associated external task tracker item identifier.").optional(),
  [COMMIT_ID]: z.string().describe("Identifier of the created commit.").optional(),
  [VALIDATED_SOURCE]: z.string().describe("Source fingerprint validated by project checks.").optional(),
  [QUALITY_REVIEW_SOURCE]: z.string().describe("Source fingerprint reviewed for code quality.").optional(),
  [REQUEST_REVIEW_SOURCE]: z.string().describe("Source fingerprint reviewed for request compliance.").optional(),
}).describe("Workflow state and review evidence available to the commit action.");
export const commitAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "commit-implementation",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Commit implementation", summary: "Commits reviewed changes.", description: "Stages the generated changes and creates a Conventional Commit, including a Beads ID when available. Set commitPaths to limit staged files.", resultSchema: { type: "null" }, effects: ["local-write"], credentials: [], requiredTools: ["git"] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Commit implementation requires workflow runtime context");
    const repositoryPath = input.repositoryPath ?? context.repositoryPath;
    const prompt = input.prompt ?? context.featurePrompt;
    if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
    if (!prompt?.trim()) throw new Error("Feature prompt is missing");
    const beadId = context[BEAD_ID];
    const taskId = context[TASK_TRACKER_ID];
    const message = conventionalCommitMessage(prompt, typeof beadId === "string" ? beadId : typeof taskId === "string" ? taskId : undefined);
    const previousCommitId = context[COMMIT_ID];
    if (typeof previousCommitId === "string") {
      await commitReviewedChanges({ repositoryPath, message, previousCommitId, paths: input.commitPaths });
      console.log(`Already committed: ${previousCommitId}`);
      return null;
    }
    const expectedSource = context[VALIDATED_SOURCE];
    if (typeof expectedSource !== "string" ||
        context[QUALITY_REVIEW_SOURCE] !== expectedSource ||
        context[REQUEST_REVIEW_SOURCE] !== expectedSource) {
      throw new Error("Source changed since review or validation; repeat both reviews and project checks before committing");
    }
    const result = await commitReviewedChanges({ repositoryPath, message, expectedSource, paths: input.commitPaths });
    runtime.workflowContext.metadata.set(COMMIT_ID, result.commitId);
    await checkpointWorkflowRun(runtime.workflowContext);
    console.log(`Committed: ${message}`);
    return null;
  },
};
