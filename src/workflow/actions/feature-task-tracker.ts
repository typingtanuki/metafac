import { createHash } from "node:crypto";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { BEAD_ID, TASK_TRACKER_CLOSED, TASK_TRACKER_ID, TASK_TRACKER_PROVIDER } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { createBeadAction } from "./create-bead.js";
import { closeBeadAction } from "./close-bead.js";
import { createTaskTracker, type TaskTrackerRuntime } from "../../integrations/task-tracker.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().describe("Feature request text used to create the task.").optional(),
  repositoryPath: z.string().describe("Local filesystem path to the task's repository.").optional(),
  commitPaths: z.array(z.string().describe("Repository-relative path to include in the implementation commit.")).describe("Repository-relative paths to include in the implementation commit.").optional(),
}).describe("Optional feature request and repository inputs for task tracker actions.");
const contextSchema = z.object({
  [TASK_TRACKER_PROVIDER]: z.enum(["beads", "github-projects", "jira"]).describe("Task tracker selected for this workflow."),
  repositoryPath: z.string().describe("Local filesystem path selected for the workflow repository.").optional(),
  featurePrompt: z.string().describe("Feature request text to record as the task.").optional(),
  [BEAD_ID]: z.string().describe("Identifier of the associated Beads issue.").optional(),
  [TASK_TRACKER_ID]: z.string().describe("Identifier of the task in the selected tracker.").optional(),
}).describe("Selected task tracker and feature task state.");

const closeContextSchema = z.object({
  [TASK_TRACKER_PROVIDER]: z.enum(["beads", "github-projects", "jira"]).describe("Task tracker containing the feature task."),
  repositoryPath: z.string().describe("Local filesystem path selected for the workflow repository.").optional(),
  [BEAD_ID]: z.string().describe("Identifier of the Beads issue to close.").optional(),
  [TASK_TRACKER_ID]: z.string().describe("Identifier of the task in the selected tracker to close.").optional(),
}).describe("Task tracker and task identifier needed to close the feature task.");
export function createFeatureTaskActions(runtime: TaskTrackerRuntime = {}) {
  const createFeatureTaskAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "create-feature-task",
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title: "Create feature task", summary: "Creates the feature work item.", description: "Creates the feature work item through the selected task tracker while preserving Beads recovery behavior.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: [] };
    },
    async run(input, context, actionRuntime) {
      if (!actionRuntime) throw new Error("Create feature task requires workflow runtime context");
      const selected = context[TASK_TRACKER_PROVIDER];
      if (selected === "beads") return createBeadAction.run(input, context, actionRuntime);
      const prompt = input.prompt ?? context.featurePrompt;
      const repositoryPath = input.repositoryPath ?? context.repositoryPath;
      if (!prompt?.trim()) throw new Error("Feature prompt is missing");
      if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
      const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
      const externalRef = `software_factory_feature_${createHash("sha256").update(prompt).digest("hex")}`;
      const trackerOptions = { repositoryPath, title, description: prompt, externalRef, signal: actionRuntime.signal };
      const tracker = createTaskTracker(selected, runtime);
      const task = await tracker.findByExternalRef(trackerOptions) ?? await tracker.create(trackerOptions);
      actionRuntime.workflowContext.metadata.set(TASK_TRACKER_ID, task.id);
      await checkpointWorkflowRun(actionRuntime.workflowContext);
      return null;
    },
  };

  const closeFeatureTaskAction: Action<FactoryOptions, typeof inputSchema, typeof closeContextSchema> = {
    id: "close-feature-task",
    inputSchema,
    contextSchema: closeContextSchema,
    describe(): PluginEntryMetadata {
      return { title: "Close feature task", summary: "Closes the created feature task.", description: "Closes the feature work item through its selected tracker after commit, safely recognizing completed tasks.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: [] };
    },
    async run(input, context, actionRuntime) {
      if (!actionRuntime) throw new Error("Close feature task requires workflow runtime context");
      const selected = context[TASK_TRACKER_PROVIDER];
      const repositoryPath = input.repositoryPath ?? context.repositoryPath;
      if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
      if (selected === "beads") return closeBeadAction.run(input, { repositoryPath, beadId: context[BEAD_ID] ?? "" }, actionRuntime);
      const id = context[TASK_TRACKER_ID];
      if (typeof id !== "string") throw new Error("Cannot close feature task: no tracker item ID was recorded");
      await createTaskTracker(selected, runtime).close({ repositoryPath, taskId: id, signal: actionRuntime.signal });
      actionRuntime.workflowContext.metadata.set(TASK_TRACKER_CLOSED, true);
      await checkpointWorkflowRun(actionRuntime.workflowContext);
      return null;
    },
  };
  return { createFeatureTaskAction, closeFeatureTaskAction };
}

const defaultActions = createFeatureTaskActions();
export const createFeatureTaskAction = defaultActions.createFeatureTaskAction;
export const closeFeatureTaskAction = defaultActions.closeFeatureTaskAction;
