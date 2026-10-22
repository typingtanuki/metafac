import { input } from "@inquirer/prompts";
import { commitChanges } from "./commit.js";
import { assertCleanRepository } from "./git.js";
import { implementFeature, selectModel } from "./implement.js";
import { reviewFeature } from "./review.js";
import { runReviewLoop, runWorkflow } from "./workflow.js";

type Context = { prompt: string; repositoryPath: string };

async function main(): Promise<void> {
  try {
    const prompt = await input({ message: "Feature prompt" });
    const repositoryPath = await input({ message: "Path to Git repository" });
    const context: Context = { prompt, repositoryPath };
    let implementation: Awaited<ReturnType<typeof implementFeature>> | undefined;

    await runWorkflow(
      [
        {
          id: "clean-repository",
          run: async ({ repositoryPath }) => {
            await assertCleanRepository(repositoryPath);
          },
        },
        {
          id: "select-model",
          dependsOn: ["clean-repository"],
          run: async () => {
            implementation = await selectModel();
          },
        },
        {
          id: "implement",
          dependsOn: ["select-model"],
          run: async ({ prompt, repositoryPath }) => {
            if (!implementation) throw new Error("Model selection did not complete");
            const selectedModel = implementation;
            await runReviewLoop(
              prompt,
              async (implementationPrompt) => {
                console.log("Starting implementation...");
                await implementFeature(implementationPrompt, repositoryPath, selectedModel);
              },
              async (priorFeedback) => {
                console.log("Reviewing implementation...");
                if (!implementation) throw new Error("Implementation did not complete");
                return reviewFeature(prompt, repositoryPath, implementation, priorFeedback);
              },
            );
          },
        },
        {
          id: "commit",
          dependsOn: ["implement"],
          run: async ({ prompt, repositoryPath }) => {
            const message = await commitChanges(repositoryPath, prompt);
            console.log(`Committed: ${message}`);
          },
        },
      ],
      context,
    );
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
