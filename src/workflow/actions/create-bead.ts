import { createHash } from "node:crypto";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { createOrRecoverFeatureBead } from "../../integrations/beads-cli.js";
import { BEAD_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().optional(),
  repositoryPath: z.string().optional(),
  commitPaths: z.array(z.string()).optional(),
});
const contextSchema = z.object({ repositoryPath: z.string().optional(), featurePrompt: z.string().optional() });

export const createBeadAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "create-feature-bead",
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Create feature bead", summary: "Creates or recovers the feature issue.", description: "Creates or recovers the matching open Beads feature issue and stores its ID.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: ["bd"] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Create feature bead requires workflow runtime context");
    const featurePrompt = input.prompt ?? context.featurePrompt;
    const repositoryPath = input.repositoryPath ?? context.repositoryPath;
    if (!featurePrompt?.trim()) throw new Error("Feature prompt is missing");
    if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
    const externalRef = `software-factory-feature:${createHash("sha256").update(featurePrompt).digest("hex")}`;
    const result = await createOrRecoverFeatureBead(repositoryPath, featurePrompt, externalRef);
    runtime.workflowContext.metadata.set(BEAD_ID, result.id);
    await checkpointWorkflowRun(runtime.workflowContext);
    if (result.reused) console.log(`Reusing matching feature bead ${result.id}`);
    return null;
  },
};
