import type { Step } from "../../types.js";
import { commitAction } from "../../actions/commit.js";
import { sourceSnapshotCurrentCheck } from "../../checks/source-snapshot-current.js";
import type { FactoryOptions } from "../types.js";

export const commitStep: Step<FactoryOptions> = {
  name: "Commit feature",
  description: "Commits the approved implementation with a generated Conventional Commit message.",
  preExecutionSwitch: sourceSnapshotCurrentCheck,
  next: { check: sourceSnapshotCurrentCheck, onPass: "Close feature task", onFailure: "Develop feature" },
  action: commitAction,
};
