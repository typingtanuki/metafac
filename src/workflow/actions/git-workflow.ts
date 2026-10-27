import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { createGitWorkflowOperations, type GitWorkflowOperations, type GitWorkflowOptions } from "../../integrations/git-workflow.js";

const GIT_OPERATION_RESULT = "gitOperationResult";
const inputSchema = z.object({
  repositoryPath: z.string().describe("Local filesystem path of the repository for the Git operation.").optional(),
  branch: z.string().describe("Branch name used by the Git operation.").optional(),
  baseBranch: z.string().describe("Base branch name used for comparison or merging.").optional(),
  remote: z.string().describe("Git remote name to push to.").optional(),
  timeoutMs: z.number().describe("Maximum Git subprocess runtime in milliseconds.").optional(),
}).describe("Optional repository, branch, remote, and timeout settings for Git operations.");
const contextSchema = z.object({}).describe("No workflow context fields are required.");

function makeAction<K extends keyof GitWorkflowOperations>(key: K, label: string): Action<GitWorkflowOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: `git-${String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title: label, summary: `${label} for the selected repository.`, description: `${label} using validated Git arguments and a bounded subprocess timeout.`, resultSchema: { type: "null" }, effects: ["local-write"], credentials: [], requiredTools: ["git"] };
    },
    async run(input, _context, runtime) {
      if (!runtime) throw new Error(`${label} requires workflow runtime context`);
      const options: GitWorkflowOptions = { ...input, repositoryPath: input.repositoryPath ?? "" };
      const result = await createGitWorkflowOperations()[key](options);
      runtime.workflowContext.metadata.set(GIT_OPERATION_RESULT, result);
      return null;
    },
  };
}

export const changeGitBranchAction = makeAction("changeBranch", "Change Git branch");
export const createGitBranchAction = makeAction("createBranch", "Create Git branch");
export const mergeGitBaseBranchAction = makeAction("mergeBaseBranch", "Merge base branch");
export const pushGitBranchAction = makeAction("push", "Push branch to remote");
