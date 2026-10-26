import { availableWorkflows } from "../workflow/catalog.js";
import { runWorkflow } from "../workflow/runner.js";
import type { RegisteredWorkflow, WorkflowContext } from "../workflow/types.js";
import { readMetafacConfig } from "./config.js";
import { findRepositoryRoot } from "./init.js";

type RunOptions = {
  cwd?: string;
  workflows?: readonly RegisteredWorkflow[];
  repositoryRoot?: (cwd: string) => Promise<string>;
  execute?: typeof runWorkflow;
};

export async function runConfiguredWorkflow(options: RunOptions = {}): Promise<WorkflowContext> {
  const workflows = options.workflows ?? availableWorkflows;
  const repositoryPath = await (options.repositoryRoot ?? findRepositoryRoot)(options.cwd ?? process.cwd());
  const config = await readMetafacConfig(repositoryPath, workflows);
  const workflow = workflows.find(({ name }) => name === config.workflow);
  if (!workflow) throw new Error(`Configured workflow "${config.workflow}" is not available`);
  return (options.execute ?? runWorkflow)(workflow, { repositoryPath });
}
