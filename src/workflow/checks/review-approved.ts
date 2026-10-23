import type { Check } from "../types.js";
import { REVIEW_APPROVED } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";

export const reviewApprovedCheck: Check<FactoryOptions> = {
  name: "Reviewer approved implementation",
  description: "Routes an approved implementation to commit and requested changes back to development.",
  check: ({ context }) => context.metadata.get(REVIEW_APPROVED) === true ? true : "Reviewer requested changes.",
};
