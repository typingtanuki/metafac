import type { Action, ActionOptions } from "../types.js";
import { runTaskTrackerOperation, type TaskTrackerOptions } from "../../integrations/task-tracker.js";

const TASK_TRACKER_RESULT = "taskTrackerResult";

function actionOptions(options: ActionOptions<TaskTrackerOptions>): TaskTrackerOptions {
  if (typeof options.repositoryPath !== "string" || !options.repositoryPath.trim() || options.repositoryPath.includes("\0")) throw new Error("Repository path is required");
  return {
    repositoryPath: options.repositoryPath.trim(),
    title: options.title,
    description: options.description,
    taskId: options.taskId,
    externalRef: options.externalRef,
    provider: options.provider,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  };
}

export const createTaskAction: Action<TaskTrackerOptions> = { name: "Create task", description: "Creates a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("create", actionOptions(options))); } };
export const readTaskAction: Action<TaskTrackerOptions> = { name: "Read task", description: "Reads a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("read", actionOptions(options))); } };
export const closeTaskAction: Action<TaskTrackerOptions> = { name: "Close task", description: "Closes a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("close", actionOptions(options))); } };
