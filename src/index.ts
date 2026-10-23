import { select } from "@inquirer/prompts";
import { runWorkflow } from "./workflow/runner.js";
import { availableWorkflows } from "./workflow/catalog.js";
import { formatWorkflowGraph, workflowChoices } from "./workflow/presentation.js";

async function main(): Promise<void> {
  try {
    while (true) {
      const workflow = await select({
        message: "Choose a workflow",
        choices: workflowChoices(availableWorkflows),
      });
      console.log(`\n${formatWorkflowGraph(workflow)}\n`);
      const choice = await select({
        message: "Continue with this workflow?",
        choices: [
          { name: "Continue", value: "continue" },
          { name: "Back to workflow selection", value: "back" },
        ],
      });
      if (choice === "back") continue;
      await runWorkflow(workflow, {});
      return;
    }
  } catch (error) {
    if (error instanceof Error && error.name === "ExitPromptError") {
      console.log("Cancelled.");
      process.exitCode = 130;
    } else {
      console.error(`Workflow failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}

await main();
