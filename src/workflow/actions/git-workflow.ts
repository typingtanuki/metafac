import type { Action, ActionOptions } from "../types.js";
import { createGitWorkflowOperations, type GitWorkflowOperations, type GitWorkflowOptions } from "../../integrations/git-workflow.js";

const GIT_OPERATION_RESULT = "gitOperationResult";

function optionsFrom(action: ActionOptions<GitWorkflowOptions>): GitWorkflowOptions {
  return {
    repositoryPath: action.repositoryPath ?? "",
    branch: action.branch,
    baseBranch: action.baseBranch,
    remote: action.remote,
    timeoutMs: action.timeoutMs,
  };
}

function makeAction<K extends keyof GitWorkflowOperations>(key: K, label: string): Action<GitWorkflowOptions> {
  return {
    name: label,
    description: `${label} using validated Git arguments and a bounded subprocess timeout.`,
    async execute(options) {
      const result = await createGitWorkflowOperations()[key](optionsFrom(options));
      options.context.metadata.set(GIT_OPERATION_RESULT, result);
    },
  };
}

export const changeGitBranchAction = makeAction("changeBranch", "Change Git branch");
export const createGitBranchAction = makeAction("createBranch", "Create Git branch");
export const mergeGitBaseBranchAction = makeAction("mergeBaseBranch", "Merge base branch");
export const pushGitBranchAction = makeAction("push", "Push branch to remote");
