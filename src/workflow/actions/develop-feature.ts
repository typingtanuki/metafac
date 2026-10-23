import type { Action } from "../types.js";
import { DEVELOPER_MODEL, getReviewFeedback } from "../metadata.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";
import { implementFeature } from "./implement-feature.js";
import { getPiModel } from "./select-model.js";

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
    const selectedModel = getPiModel(options.context.metadata, DEVELOPER_MODEL);
    await implementFeature(implementationPrompt(prompt, getReviewFeedback(options.context.metadata)), repositoryPath, selectedModel);
  },
};
