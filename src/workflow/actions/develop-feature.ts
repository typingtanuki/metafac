import type { Action } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";
import { implementFeature, selectPiModel } from "./implement-feature.js";
import { reviewFeature } from "./review-feature.js";
import { runReviewLoop } from "./review-loop.js";

export const developFeatureAction: Action<FactoryOptions> = {
  name: "Develop and review feature",
  description: "Selects one pi model, implements the request, and applies reviewer feedback until approved or the retry limit is reached.",
  async execute({ prompt, repositoryPath }) {
    const selectedModel = await selectPiModel();
    await runReviewLoop(
      prompt,
      async (implementationPrompt) => implementFeature(implementationPrompt, repositoryPath, selectedModel),
      async (priorFeedback) => reviewFeature(prompt, repositoryPath, selectedModel, priorFeedback),
    );
  },
};
