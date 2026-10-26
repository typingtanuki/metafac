import type { Action, Check, Step } from "../../types.js";
import { getConfiguredTaskTrackerProvider } from "../../../integrations/task-tracker.js";
import { BEADS_ENABLED, TASK_TRACKER_PROVIDER } from "../../metadata.js";
import type { FactoryOptions } from "../types.js";

const trackerAvailable: Check<FactoryOptions> = {
  name: "Task tracker available",
  description: "Uses explicit tracker configuration or the detected local Beads workspace.",
  async check({ repositoryPath, context }) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    if (await getConfiguredTaskTrackerProvider(repositoryPath) || context.metadata.get(BEADS_ENABLED) === true) return true;
    return "No task tracker is configured; continuing without task tracking.";
  },
};

const recordTaskTracker: Action<FactoryOptions> = {
  name: "Record task tracker",
  description: "Stores the provider selected for this workflow run.",
  async execute({ repositoryPath, context }) {
    if (!repositoryPath?.trim()) throw new Error("Repository path is required");
    const provider = await getConfiguredTaskTrackerProvider(repositoryPath);
    const selected = provider ?? (context.metadata.get(BEADS_ENABLED) === true ? "beads" : undefined);
    if (!selected) throw new Error("Task tracker detection changed during the workflow");
    context.metadata.set(TASK_TRACKER_PROVIDER, selected);
  },
};

export const taskTrackerDetectionStep: Step<FactoryOptions> = {
  name: "Detect task tracker",
  description: "Selects the configured task tracker or the detected Beads workspace; issue tracking is optional.",
  preExecutionSwitch: trackerAvailable,
  action: recordTaskTracker,
  next: "Check clean repository",
};
