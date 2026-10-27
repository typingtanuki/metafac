import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { createGitWorkflowOperations, type GitWorkflowOperations, type GitWorkflowOptions } from "../../integrations/git-workflow.js";

const GIT_OPERATION_RESULT = "gitOperationResult";
const inputSchema = z.object({ repositoryPath: z.string().optional(), branch: z.string().optional(), baseBranch: z.string().optional(), remote: z.string().optional(), timeoutMs: z.number().optional() });
const contextSchema = z.object({});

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
