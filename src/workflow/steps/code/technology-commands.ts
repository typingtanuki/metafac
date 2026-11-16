import { resolve } from "node:path";
import { z } from "zod";
import { createGradleTaskCommand, runTechnologyCommand, technologyCommandFactories, type TechnologyCommand, type TechnologyCommandRuntime } from "../../../integrations/technology-commands.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import { fullOutputReference, processDiagnostics } from "../../../integrations/process-diagnostics.js";
import { TECHNOLOGY_COMMAND_EVIDENCE } from "../../metadata.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Filesystem path to the project where the command runs.") }).describe("Repository input for a technology validation command.");
const contextSchema = z.object({}).describe("No workflow context is required to run the command.");

function commandStep(command: TechnologyCommand, runtime: TechnologyCommandRuntime): Step<FactoryOptions> {
  const { name, description } = command;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: `run-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: [],
    }),
    async run(options, _context, workflowRuntime) {
      if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
      if (!workflowRuntime) throw new Error("Workflow action runtime is required to record command evidence");
      const root = resolve(options.repositoryPath);
      const { file, args } = await command.create(root);
      const sourceFingerprint = await workingTreeFingerprint(root);
      const result = await runTechnologyCommand(file, args, root, runtime);
      if (result.exitCode !== 0) throw new Error(`${name} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(TECHNOLOGY_COMMAND_EVIDENCE);
      const evidence = Array.isArray(previous) ? previous : [];
      if (sourceFingerprint !== await workingTreeFingerprint(root)) throw new Error(`${name} changed the source tree during execution; no command evidence was recorded`);
      metadata.set(TECHNOLOGY_COMMAND_EVIDENCE, [...evidence, { name, file, args, exitCode: result.exitCode, sourceFingerprint }]);
      console.log(`${name} passed`);
      return null;
    },
  };
  return { name, description, action };
}

export function createGradleStep(
  action: string,
  runtime: TechnologyCommandRuntime = {},
  labels: Partial<Pick<TechnologyCommand, "name" | "description">> = {},
): Step<FactoryOptions> {
  const command: TechnologyCommand = {
    name: labels.name ?? `Gradle ${action}`,
    description: labels.description ?? `Runs the Gradle ${action} task.`,
    gradleAction: action,
    create: (root) => createGradleTaskCommand(action, root),
  };
  return commandStep(command, runtime);
}

export function createTechnologySteps(technology: "java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle" | "kmp-gradle", runtime: TechnologyCommandRuntime = {}): Step<FactoryOptions>[] {
  return technologyCommandFactories(technology).map((command) =>
    command.gradleAction === undefined ? commandStep(command, runtime) : createGradleStep(command.gradleAction, runtime, command),
  );
}
