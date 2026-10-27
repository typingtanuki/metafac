import { select } from "@inquirer/prompts";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { piModelKey, type ModelRole } from "../metadata.js";

type AvailablePiModel = Awaited<ReturnType<ModelRuntime["getAvailable"]>>[number];

export async function selectPiModel(): Promise<{ model: AvailablePiModel; modelRuntime: ModelRuntime }> {
  const modelRuntime = await ModelRuntime.create();
  const models = await modelRuntime.getAvailable();
  if (!models.length) throw new Error("No pi models with configured credentials are available");
  const model = await select({
    message: "Choose a pi model",
    choices: models.map((model) => ({ name: `${model.provider}/${model.id}`, value: model })),
  });
  return { model, modelRuntime };
}
export type PiSelection = Awaited<ReturnType<typeof selectPiModel>>;


export const piModelContextSchema = z.object({
  model: z.object({
    id: z.string().describe("Identifier of the selected model."),
  }).passthrough().describe("Selected model details, including provider-specific metadata."),
}).passthrough().describe("Context containing the selected pi model and runtime metadata.");
const emptySchema = z.object({}).describe("No input fields are required for this action.");

export function getPiModel(metadata: ReadonlyMap<string, unknown>, identifier: ModelRole): PiSelection {
  const selection = metadata.get(piModelKey(identifier));
  if (!selection || typeof selection !== "object" || !("model" in selection) || !("modelRuntime" in selection)) {
    throw new Error(`No pi model was selected for ${identifier}`);
  }
  return selection as PiSelection;
}

export function selectModelAction<T extends object>(
  identifier: ModelRole,
  chooseModel: () => Promise<PiSelection> = selectPiModel,
): Action<T, typeof emptySchema, typeof emptySchema> {
  return {
    id: `select-${identifier}-model`,
    inputSchema: emptySchema,
    contextSchema: emptySchema,
    describe(): PluginEntryMetadata {
      return { title: `Select ${identifier} model`, summary: `Selects a model for ${identifier} work.`, description: `Selects the pi model for ${identifier} work.`, resultSchema: { type: "null" }, effects: ["local-execution"], credentials: [], requiredTools: [] };
    },
    async run(_input, _context, runtime) {
      if (!runtime) throw new Error(`Select ${identifier} model requires workflow runtime context`);
      runtime.workflowContext.metadata.set(piModelKey(identifier), await chooseModel());
      return null;
    },
  };
}
