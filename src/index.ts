import { input } from "@inquirer/prompts";
import { commitChanges } from "./commit.js";
import { assertCleanRepository } from "./git.js";
import { implementFeature } from "./implement.js";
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
            console.log("Checking repository...");
            await assertCleanRepository(repositoryPath);
          },
        },
        {
          id: "implement",
          dependsOn: ["clean-repository"],
          run: async ({ prompt, repositoryPath }) => {
            await runReviewLoop(
              prompt,
              async (implementationPrompt) => {
                console.log("Starting implementation...");
                implementation = await implementFeature(implementationPrompt, repositoryPath);
              },
              async () => {
                console.log("Reviewing implementation...");
                if (!implementation) throw new Error("Implementation did not complete");
                return reviewFeature(prompt, repositoryPath, implementation);
              },
            );
          },
        },
        {
          id: "commit",
          dependsOn: ["implement"],
          run: async ({ prompt, repositoryPath }) => {
            console.log("Committing implementation...");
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
