import { commitChanges } from "./commit.js";
import { assertCleanRepository } from "./git.js";
import { implementFeature } from "./implement.js";
import { runWorkflow } from "./workflow.js";

type Context = { prompt: string; repositoryPath: string };

const [prompt, repositoryPath] = process.argv.slice(2);

if (!prompt || !repositoryPath) {
  console.error('Usage: npm start -- "feature prompt" /path/to/repository');
  process.exitCode = 1;
} else {
  const context: Context = { prompt, repositoryPath };
  try {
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
            console.log("Starting implementation...");
            await implementFeature(prompt, repositoryPath);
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
    console.error(`Workflow failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
