import { createHash } from "node:crypto";
import type { Action, ActionOptions } from "../types.js";
import { BEAD_ID, BEADS_ENABLED, TASK_TRACKER_CLOSED, TASK_TRACKER_ID, TASK_TRACKER_PROVIDER } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";
import { createBeadAction } from "./create-bead.js";
import { closeBeadAction } from "./close-bead.js";
import { createTaskTracker, type TaskTrackerProvider, type TaskTrackerRuntime } from "../../integrations/task-tracker.js";

function provider(options: ActionOptions<FactoryOptions>): TaskTrackerProvider {
  const value = options.context.metadata.get(TASK_TRACKER_PROVIDER);
  if (value !== "beads" && value !== "github-projects" && value !== "jira") throw new Error("No supported task tracker was selected");
  return value;
}

export function createFeatureTaskActions(runtime: TaskTrackerRuntime = {}) {
  const createFeatureTaskAction: Action<FactoryOptions> = {
    name: "Create feature task",
    description: "Creates the feature work item through the selected task tracker while preserving Beads recovery behavior.",
    async execute(options) {
      const selected = provider(options);
      if (selected === "beads") {
        await createBeadAction.execute(options);
        return;
      }
      const prompt = requireFeaturePrompt(options);
      const repositoryPath = requireRepositoryPath(options);
      const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
      const externalRef = `software_factory_feature_${createHash("sha256").update(prompt).digest("hex")}`;
      const tracker = createTaskTracker(selected, runtime);
      const trackerOptions = { repositoryPath, title, description: prompt, externalRef, signal: options.signal };
      const task = await tracker.findByExternalRef(trackerOptions) ?? await tracker.create(trackerOptions);
      options.context.metadata.set(TASK_TRACKER_ID, task.id);
      await checkpointWorkflowRun(options.context);
    },
  };

  const closeFeatureTaskAction: Action<FactoryOptions> = {
    name: "Close feature task",
    description: "Closes the feature work item through its selected tracker after commit, safely recognizing completed tasks.",
    async execute(options) {
      const selected = provider(options);
      if (selected === "beads") {
        await closeBeadAction.execute(options);
        return;
      }
      const repositoryPath = requireRepositoryPath(options);
      const id = options.context.metadata.get(TASK_TRACKER_ID);
      if (typeof id !== "string") throw new Error("Cannot close feature task: no tracker item ID was recorded");
      await createTaskTracker(selected, runtime).close({ repositoryPath, taskId: id, signal: options.signal });
      options.context.metadata.set(TASK_TRACKER_CLOSED, true);
      await checkpointWorkflowRun(options.context);
    },
  };

  return { createFeatureTaskAction, closeFeatureTaskAction };
}

const defaultActions = createFeatureTaskActions();
export const createFeatureTaskAction = defaultActions.createFeatureTaskAction;
export const closeFeatureTaskAction = defaultActions.closeFeatureTaskAction;

export const featureTaskTrackerSelectedSwitch = (options: { context: { metadata: ReadonlyMap<string, unknown> } }): true | string => {
  const selected = options.context.metadata.get(TASK_TRACKER_PROVIDER);
  return selected === "beads" || selected === "github-projects" || selected === "jira" ? true : "No task tracker is configured.";
};

export const closeFeatureTaskSwitch = (options: { context: { metadata: ReadonlyMap<string, unknown> } }): true | string => {
  const selected = options.context.metadata.get(TASK_TRACKER_PROVIDER);
  const id = selected === "beads" ? options.context.metadata.get(BEAD_ID) : options.context.metadata.get(TASK_TRACKER_ID);
  return (selected === "beads" && options.context.metadata.get(BEADS_ENABLED) === true || selected !== "beads" && (selected === "github-projects" || selected === "jira")) && typeof id === "string"
    ? true
    : "No task was created.";
};
