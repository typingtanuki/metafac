import type { Step } from "../types.js";
import { commitAction } from "../actions/commit.js";
import type { FactoryOptions } from "./types.js";

export const commitStep: Step<FactoryOptions> = {
  name: "Commit feature",
  description: "Commits the approved implementation with a generated Conventional Commit message.",
  dependsOn: ["Develop feature"],
  action: commitAction,
};
