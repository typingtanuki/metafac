import type { Step } from "../../types.js";
import type { BackportOptions, GitWorkflowOptions } from "../../../integrations/git-workflow.js";
import { changeGitBranchAction, createGitBranchAction, mergeGitBaseBranchAction, prepareBackportAction, pushGitBranchAction } from "../../actions/git-workflow.js";

export const changeGitBranchStep: Step<GitWorkflowOptions> = { name: "Change Git branch", description: "Switches to the selected branch.", action: changeGitBranchAction };
export const createGitBranchStep: Step<GitWorkflowOptions> = { name: "Create Git branch", description: "Creates and switches to a branch.", action: createGitBranchAction };
export const mergeGitBaseBranchStep: Step<GitWorkflowOptions> = { name: "Merge base branch", description: "Merges the configured base branch into the current branch.", action: mergeGitBaseBranchAction };
export const pushGitBranchStep: Step<GitWorkflowOptions> = { name: "Push branch to remote", description: "Pushes the current HEAD to the configured remote branch; this step mutates remote state.", action: pushGitBranchAction };
export const prepareBackportStep: Step<BackportOptions> = { name: "Prepare backport branch", description: "Cherry-picks an exact commit onto an explicit release branch; conflicts halt for review.", action: prepareBackportAction };
