import { input } from "@inquirer/prompts";
import { runWorkflow } from "./workflow/runner.js";
import { featureWorkflow } from "./workflow/feature-workflow.js";
import type { FactoryOptions } from "./workflow/steps/types.js";

async function main(): Promise<void> {
  try {
    const options: FactoryOptions = {
      prompt: await input({ message: "Feature prompt" }),
      repositoryPath: await input({ message: "Path to Git repository" }),
    };
    await runWorkflow(featureWorkflow, options);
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
