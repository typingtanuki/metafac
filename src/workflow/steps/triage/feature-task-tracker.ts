import { z } from "zod";
import type { Check, Step } from "../../types.js";
import { closeFeatureTaskAction, createFeatureTaskAction } from "../../actions/feature-task-tracker.js";
import { BEAD_ID, BEADS_ENABLED, TASK_TRACKER_ID, TASK_TRACKER_PROVIDER } from "../../metadata.js";
import { checkMetadata } from "../../checks/contract.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({});
const trackerContextSchema = z.object({
  [TASK_TRACKER_PROVIDER]: z.enum(["beads", "github-projects", "jira"]).optional(),
});
const featureTaskTrackerSelectedSwitch: Check<FactoryOptions, typeof inputSchema, typeof trackerContextSchema> = {
  id: "feature-task-tracker-selected",
  inputSchema,
  contextSchema: trackerContextSchema,
  describe: () => checkMetadata(
    "Task tracker selected",
    "Skips task creation when tracking is disabled.",
    "Checks whether a supported task tracker was selected for this workflow run.",
  ),
  evaluate: (_input, context) => context[TASK_TRACKER_PROVIDER]
    ? true
    : "No task tracker is configured.",
};

const closeContextSchema = z.object({
  [TASK_TRACKER_PROVIDER]: z.enum(["beads", "github-projects", "jira"]).optional(),
  [BEADS_ENABLED]: z.boolean().optional(),
  [BEAD_ID]: z.string().optional(),
  [TASK_TRACKER_ID]: z.string().optional(),
});
const closeFeatureTaskSwitch: Check<FactoryOptions, typeof inputSchema, typeof closeContextSchema> = {
  id: "feature-task-created",
  inputSchema,
  contextSchema: closeContextSchema,
  describe: () => checkMetadata(
    "Task was created",
    "Skips closure when no task was created.",
    "Checks that the selected tracker has an item ID and, for Beads, that the workspace remains enabled.",
  ),
  evaluate: (_input, context) => {
    const selected = context[TASK_TRACKER_PROVIDER];
    const id = selected === "beads" ? context[BEAD_ID] : context[TASK_TRACKER_ID];
    return (selected === "beads" && context[BEADS_ENABLED] === true || selected !== "beads" && (selected === "github-projects" || selected === "jira")) && typeof id === "string"
      ? true
      : "No task was created.";
  },
};

export const createFeatureTaskStep: Step<FactoryOptions> = {
  name: "Create feature task",
  description: "Creates the requested work item through the selected task tracker, when configured.",
  preExecutionSwitch: featureTaskTrackerSelectedSwitch,
  action: createFeatureTaskAction,
  next: "Develop feature",
};

export const closeFeatureTaskStep: Step<FactoryOptions> = {
  name: "Close feature task",
  description: "Closes the tracked work item after the implementation commit succeeds.",
  preExecutionSwitch: closeFeatureTaskSwitch,
  action: closeFeatureTaskAction,
};
