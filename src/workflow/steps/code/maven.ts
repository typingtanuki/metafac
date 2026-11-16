import { z } from "zod";
import { runMavenCommand, type MavenCommandResult, type MavenCommandRuntime, type MavenOperation } from "../../../integrations/maven-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const MAVEN_COMMAND_RESULTS = "mavenCommandResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing the Maven project and optional wrapper.") })
  .describe("Repository for a caller-selected Maven lifecycle operation.");
const contextSchema = z.object({}).describe("Maven lifecycle operations need no prior workflow context.");
const operations: readonly MavenOperation[] = ["build", "test", "verify", "package"];

function createMavenStep(operation: MavenOperation, runtime: MavenCommandRuntime): Step<FactoryOptions> {
  const name = `Maven ${operation}`;
  const description = `Runs the Maven ${operation} lifecycle operation using the project wrapper when available.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: `run-maven-${operation}`,
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["maven"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Maven operations require workflow runtime context");
      const result: MavenCommandResult = await runMavenCommand({ projectPath: input.repositoryPath, operation }, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(MAVEN_COMMAND_RESULTS);
      metadata.set(MAVEN_COMMAND_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(result.summary);
      return null;
    },
  };
  return { name, description, action };
}

export function createMavenSteps(runtime: MavenCommandRuntime = {}): Step<FactoryOptions>[] {
  return operations.map((operation) => createMavenStep(operation, runtime));
}
