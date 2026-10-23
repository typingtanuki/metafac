import type { Action } from "../types.js";
import { getReviewFeedback, PI_MODEL } from "../metadata.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";
import { implementFeature, selectPiModel } from "./implement-feature.js";

type PiSelection = Awaited<ReturnType<typeof selectPiModel>>;

export function implementationPrompt(prompt: string, feedback: string[]): string {
  return feedback.length
    ? `${prompt}\n\nThe current implementation is in the working tree. Preserve useful existing work and address every item below. Do not repeat an approach that already failed.\n\nReviewer feedback:\n${feedback.map((item, index) => `${index + 1}. ${item}`).join("\n")}`
    : prompt;
}

export const developFeatureAction: Action<FactoryOptions> = {
  name: "Develop feature",
  description: "Uses pi to implement the original request and, on graph re-entry, all reviewer feedback recorded so far.",
  async execute(options) {
    const prompt = requireFeaturePrompt(options);
    const repositoryPath = requireRepositoryPath(options);
    let selectedModel = options.context.metadata.get(PI_MODEL) as PiSelection | undefined;
    if (!selectedModel) {
      selectedModel = await selectPiModel();
      options.context.metadata.set(PI_MODEL, selectedModel);
    }
    await implementFeature(implementationPrompt(prompt, getReviewFeedback(options.context.metadata)), repositoryPath, selectedModel);
  },
};
