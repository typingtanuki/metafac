import { resolve } from "node:path";
import { runTechnologyCommand, technologyCommandFactories, type TechnologyCommand, type TechnologyCommandRuntime } from "../../../integrations/technology-commands.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import { processDiagnostics } from "../../../integrations/process-diagnostics.js";
import { VALIDATED_SOURCE } from "../../metadata.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

function commandStep(command: TechnologyCommand, runtime: TechnologyCommandRuntime): Step<FactoryOptions> {
  const { name, description } = command;
  const action: Action<FactoryOptions> = {
    name,
    description,
    async execute(options) {
      if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
      const root = resolve(options.repositoryPath);
      const { file, args } = await command.create(root);
      const result = await runTechnologyCommand(file, args, root, runtime);
      if (result.exitCode !== 0) throw new Error(`${name} failed (exit ${result.exitCode})${processDiagnostics(result)}`);
      options.context.metadata.set(VALIDATED_SOURCE, await workingTreeFingerprint(root));
      console.log(`${name} passed`);
    },
  };
  return { name, description, action };
}

export function createTechnologySteps(technology: "java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle" | "kmp-gradle", runtime: TechnologyCommandRuntime = {}): Step<FactoryOptions>[] {
  return technologyCommandFactories(technology).map((command) => commandStep(command, runtime));
}
