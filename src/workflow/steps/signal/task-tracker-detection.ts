import { z } from "zod";
import type { Action, Check, Step } from "../../types.js";
import { getConfiguredTaskTrackerProvider } from "../../../integrations/task-tracker.js";
import { BEADS_ENABLED, TASK_TRACKER_PROVIDER } from "../../metadata.js";
import { checkMetadata } from "../../checks/contract.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Filesystem path used to find tracker configuration and a local Beads workspace.") }).describe("Repository input for task tracker detection.");
const trackerContextSchema = z.object({ [BEADS_ENABLED]: z.boolean().optional().describe("Whether detection found an enabled local Beads workspace.") }).describe("Detected workspace state used to determine task tracker availability.");
const trackerAvailable: Check<FactoryOptions, typeof inputSchema, typeof trackerContextSchema> = {
  id: "task-tracker-available",
  inputSchema,
  contextSchema: trackerContextSchema,
  describe: () => checkMetadata(
    "Task tracker available",
    "Uses explicit tracker configuration or the detected local Beads workspace.",
    "Checks whether task tracking is configured or a Beads workspace was detected.",
    ["local-execution", "local-write"],
  ),
  async evaluate({ repositoryPath }, context) {
    if (!repositoryPath?.trim()) return "Repository path was not provided.";
    if (await getConfiguredTaskTrackerProvider(repositoryPath) || context[BEADS_ENABLED] === true) return true;
    return "No task tracker is configured; continuing without task tracking.";
  },
};

const recordContextSchema = z.object({ [BEADS_ENABLED]: z.boolean().optional().describe("Whether detection found an enabled local Beads workspace.") }).describe("Detected workspace state used when recording the selected tracker.");
const recordTaskTracker: Action<FactoryOptions, typeof inputSchema, typeof recordContextSchema> = {
  id: "record-task-tracker",
  inputSchema,
  contextSchema: recordContextSchema,
  describe: () => ({
    title: "Record task tracker",
    summary: "Stores the provider selected for this workflow run.",
    description: "Detects and records the configured task tracker or enabled local Beads workspace.",
    resultSchema: { type: "null" },
    effects: ["local-execution", "local-write"],
    credentials: [],
    requiredTools: [],
  }),
  async run({ repositoryPath }, context, runtime) {
    if (!repositoryPath?.trim()) throw new Error("Repository path is required");
    const provider = await getConfiguredTaskTrackerProvider(repositoryPath);
    const selected = provider ?? (context[BEADS_ENABLED] === true ? "beads" : undefined);
    if (!selected) throw new Error("Task tracker detection changed during the workflow");
    if (!runtime) throw new Error("Workflow action runtime is required to record task tracker metadata");
    runtime.workflowContext.metadata.set(TASK_TRACKER_PROVIDER, selected);
    return null;
  },
};

export const taskTrackerDetectionStep: Step<FactoryOptions> = {
  name: "Detect task tracker",
  description: "Selects the configured task tracker or the detected Beads workspace; issue tracking is optional.",
  preExecutionSwitch: trackerAvailable,
  action: recordTaskTracker,
  next: "Check clean repository",
};
