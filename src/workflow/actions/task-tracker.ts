import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { runTaskTrackerOperation, type TaskTrackerOptions } from "../../integrations/task-tracker.js";

const TASK_TRACKER_RESULT = "taskTrackerResult";
const inputSchema = z.object({
  repositoryPath: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  taskId: z.string().optional(),
  externalRef: z.string().optional(),
  provider: z.enum(["beads", "github-projects", "jira"]).optional(),
  timeoutMs: z.number().optional(),
});
const contextSchema = z.object({});
type Operation = "create" | "read" | "close";

function action(operation: Operation, title: string, summary: string): Action<TaskTrackerOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: `${operation}-task`,
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title, summary, description: summary, resultSchema: { type: "null" }, effects: [operation === "read" ? "network-read" : "remote-write"], credentials: [], requiredTools: [] };
    },
    async run(input, _context, runtime) {
      if (!runtime) throw new Error(`${title} requires workflow runtime context`);
      const options = actionOptions({ ...input, signal: runtime.signal });
      const result = await runTaskTrackerOperation(operation, options);
      runtime.workflowContext.metadata.set(TASK_TRACKER_RESULT, result);
      return null;
    },
  };
}

function actionOptions(options: TaskTrackerOptions): TaskTrackerOptions {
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

export const createTaskAction = action("create", "Create task", "Creates a task using the configured or detected task tracker.");
export const readTaskAction = action("read", "Read task", "Reads a task using the configured or detected task tracker.");
export const closeTaskAction = action("close", "Close task", "Closes a task using the configured or detected task tracker.");
