import { z } from "zod";
import { planKmpMavenPublications, type KmpMavenPublicationPlan, type KmpPublicationRuntime } from "../../../integrations/kmp-publications.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const KMP_MAVEN_PUBLICATION_PLANS = "kmpMavenPublicationPlans";
const inputSchema = z.object({ repositoryPath: z.string().min(1) }).describe("Repository whose Gradle publication tasks are dry-run.");
const contextSchema = z.object({}).describe("KMP Maven publication planning needs no prior context.");

/** Plans publication only; actual publishing is intentionally host-side and never an Action. */
export function createKmpMavenPublicationPlanStep(options: { destinationUrl: string; tasks: readonly string[] }, runtime: KmpPublicationRuntime = {}): Step<FactoryOptions> {
  const selected = Object.freeze([...options.tasks]);
  const name = "Plan KMP Maven publications";
  const description = `Dry-runs the selected Maven publication tasks to ${options.destinationUrl}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "plan-kmp-maven-publications", inputSchema, contextSchema,
    describe: () => ({ title: name, summary: description, description, resultSchema: { type: "null" }, effects: ["local-execution", "local-write"], credentials: [], requiredTools: ["Gradle wrapper or installed Gradle"] }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("KMP publication planning requires workflow runtime context");
      const plan: KmpMavenPublicationPlan = await planKmpMavenPublications({ repositoryPath: input.repositoryPath, destinationUrl: options.destinationUrl, tasks: selected }, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(KMP_MAVEN_PUBLICATION_PLANS);
      metadata.set(KMP_MAVEN_PUBLICATION_PLANS, [...(Array.isArray(previous) ? previous : []), plan]);
      return null;
    },
  };
  return { name, description, action };
}
