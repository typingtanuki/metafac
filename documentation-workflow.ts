import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runWorkflow } from "./src/workflow/runner.js";
import type { Workflow } from "./src/workflow/types.js";
import { cleanRepositoryStep } from "./src/workflow/steps/triage/clean-repository.js";
import { selectModelStep } from "./src/workflow/steps/triage/select-model.js";
import { REVIEWER_MODEL } from "./src/workflow/metadata.js";
import { promptForRepositoryStep } from "./src/workflow/steps/signal/prompt-for-repository.js";
import { updateDocumentationStep } from "./src/workflow/steps/code/update-documentation.js";
import type { FactoryOptions } from "./src/workflow/steps/types.js";

const execFileAsync = promisify(execFile);
const commitDocumentation: NonNullable<Workflow<FactoryOptions>["steps"][number]["action"]> = {
  name: "Commit documentation",
  description: "Commits documentation updates after the workflow starts from a clean repository.",
  async execute(options) {
    const repositoryPath = options.repositoryPath;
    if (!repositoryPath) throw new Error("Repository path was not provided");
    const git = (args: string[]) => execFileAsync("git", ["-C", repositoryPath, ...args]);
    const { stdout: changed } = await git(["status", "--porcelain"]);
    if (!changed.trim()) {
      console.log("No documentation changes to commit.");
      return;
    }
    await git(["add", "-A"]);
    await git(["commit", "-m", "docs: update documentation"]);
  },
};

export const workflow: Workflow<FactoryOptions> = {
  name: "Documentation workflow",
  description: "Reviews documentation against working-tree changes and commits the resulting updates.",
  startStep: "Enter repository path",
  steps: [
    { ...promptForRepositoryStep, next: "Check clean repository" },
    { ...cleanRepositoryStep, next: "Select reviewer model" },
    selectModelStep<FactoryOptions>(REVIEWER_MODEL, "Update documentation"),
    { ...updateDocumentationStep, next: "Commit documentation" },
    { name: "Commit documentation", description: "Commits documentation changes.", action: commitDocumentation },
  ],
};

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runWorkflow(workflow, { repositoryPath: process.cwd() });
}
