import type { Step } from "../../types.js";
import { closeFeatureTaskAction, closeFeatureTaskSwitch, createFeatureTaskAction, featureTaskTrackerSelectedSwitch } from "../../actions/feature-task-tracker.js";
import type { FactoryOptions } from "../types.js";

export const createFeatureTaskStep: Step<FactoryOptions> = {
  name: "Create feature task",
  description: "Creates the requested work item through the selected task tracker, when configured.",
  preExecutionSwitch: { name: "Task tracker selected", description: "Skips task creation when tracking is disabled.", check: featureTaskTrackerSelectedSwitch },
  action: createFeatureTaskAction,
  next: "Develop feature",
};

export const closeFeatureTaskStep: Step<FactoryOptions> = {
  name: "Close feature task",
  description: "Closes the tracked work item after the implementation commit succeeds.",
  preExecutionSwitch: { name: "Task was created", description: "Skips closure when no task was created.", check: closeFeatureTaskSwitch },
  action: closeFeatureTaskAction,
};
