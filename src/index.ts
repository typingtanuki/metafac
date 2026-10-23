import { input } from "@inquirer/prompts";
import { BEAD_ID, BEADS_ENABLED, closeFeatureBead, createFeatureBead, detectBeads } from "./beads.js";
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
          id: "detect-beads",
          run: async ({ repositoryPath }, metadata) => {
            metadata.set(BEADS_ENABLED, await detectBeads(repositoryPath));
          },
        },
        {
          id: "clean-repository",
          dependsOn: ["detect-beads"],
          run: async ({ repositoryPath }) => {
            await assertCleanRepository(repositoryPath);
          },
        },
        {
          id: "create-bead",
          dependsOn: ["clean-repository"],
          run: async ({ prompt, repositoryPath }, metadata) => {
            if (metadata.get(BEADS_ENABLED) === true) {
              metadata.set(BEAD_ID, await createFeatureBead(repositoryPath, prompt));
            }
          },
        },
        {
          id: "select-model",
          dependsOn: ["create-bead"],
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
          run: async ({ prompt, repositoryPath }, metadata) => {
            const beadId = metadata.get(BEAD_ID);
            const message = await commitChanges(repositoryPath, prompt, typeof beadId === "string" ? beadId : undefined);
            console.log(`Committed: ${message}`);
          },
        },
        {
          id: "close-bead",
          dependsOn: ["commit"],
          run: async ({ repositoryPath }, metadata) => {
            const beadId = metadata.get(BEAD_ID);
            if (metadata.get(BEADS_ENABLED) === true && typeof beadId === "string") {
              await closeFeatureBead(repositoryPath, beadId);
            }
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
