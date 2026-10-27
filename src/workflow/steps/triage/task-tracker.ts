import type { Step } from "../../types.js";
import type { TaskTrackerOptions } from "../../../integrations/task-tracker.js";
import { closeTaskAction, createTaskAction, readTaskAction } from "../../actions/task-tracker.js";

export const createTaskStep: Step<TaskTrackerOptions> = { name: "Create task", description: "Creates a provider-neutral task using the project's configured tracker.", action: createTaskAction };
export const readTaskStep: Step<TaskTrackerOptions> = { name: "Read task", description: "Reads a provider-neutral task using the project's configured tracker.", action: readTaskAction };
export const closeTaskStep: Step<TaskTrackerOptions> = { name: "Close task", description: "Closes a provider-neutral task using the project's configured tracker.", action: closeTaskAction };
