import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import {
  BEAD_CLOSED,
  BEAD_ID,
  BEADS_ENABLED,
  COMMIT_ID,
  DEVELOPER_MODEL,
  FINDING_BEAD_IDS,
  REVIEW_APPROVED,
  REVIEWER_MODEL,
  REVIEW_RETRIES,
  TASK_TRACKER_CLOSED,
  TASK_TRACKER_ID,
  TASK_TRACKER_PROVIDER,
  QUALITY_REVIEW_SOURCE,
  REQUEST_REVIEW_SOURCE,
  VALIDATED_SOURCE,
  piModelKey,
} from "./metadata.js";
import type { WorkflowContext, WorkflowRunStatus } from "./types.js";

const MAX_RUN_RECORDS = 100;

export type PersistedWorkflowRun = {
  id: string;
  workflowName: string;
  startedAt: string;
  finishedAt?: string;
  status: WorkflowRunStatus;
  error?: string;
  steps: WorkflowContext["steps"];
  metadata: Record<string, unknown>;
};

function runsDirectory(): string {
  return process.env.SOFTWARE_FACTORY_RUNS_DIR || join(homedir(), ".software-factory", "runs");
}

function safeMetadata(metadata: ReadonlyMap<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of [BEADS_ENABLED, BEAD_ID, BEAD_CLOSED, COMMIT_ID, FINDING_BEAD_IDS, REVIEW_APPROVED, REVIEW_RETRIES, TASK_TRACKER_CLOSED, TASK_TRACKER_ID, TASK_TRACKER_PROVIDER, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE]) {
    const value = metadata.get(key);
    if (typeof value === "boolean" || (typeof value === "string" && value.length < 500) || (typeof value === "number" && Number.isFinite(value))) {
      safe[key] = value;
    } else if (key === FINDING_BEAD_IDS && Array.isArray(value) && value.every((item) => typeof item === "string")) {
      safe[key] = value;
    }
  }
  for (const role of [DEVELOPER_MODEL, REVIEWER_MODEL] as const) {
    const selection = metadata.get(piModelKey(role));
    if (selection && typeof selection === "object" && "model" in selection) {
      const model = selection.model;
      if (model && typeof model === "object" && "provider" in model && "id" in model && typeof model.provider === "string" && typeof model.id === "string") {
        safe[piModelKey(role)] = `${model.provider}/${model.id}`;
      }
    }
  }
  return safe;
}

function persistedRun(context: WorkflowContext): PersistedWorkflowRun {
  return {
    id: context.id,
    workflowName: context.workflowName,
    startedAt: context.startedAt,
    ...(context.finishedAt && { finishedAt: context.finishedAt }),
    status: context.status,
    ...(context.error && { error: sanitizeError(context.error) }),
    steps: context.steps.map((step) => ({
      ...step,
      ...(step.error && { error: sanitizeError(step.error) }),
    })),
    metadata: safeMetadata(context.metadata),
  };
}

export function sanitizeError(message: string): string {
  return message
    .replaceAll(homedir(), "~")
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED]")
    .replace(/((?:api[_ -]?key|password|secret|token)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .slice(0, 500);
}

async function pruneOldRuns(directory: string): Promise<void> {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".json"));
  if (files.length <= MAX_RUN_RECORDS) return;
  const dated = await Promise.all(files.map(async (file) => ({ file, modified: (await stat(join(directory, file))).mtimeMs })));
  dated.sort((a, b) => a.modified - b.modified);
  await Promise.all(dated.slice(0, files.length - MAX_RUN_RECORDS).map(({ file }) => rm(join(directory, file), { force: true })));
}

export async function persistWorkflowRun(context: WorkflowContext): Promise<void> {
  const directory = runsDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = join(directory, `${context.id}.json`);
  const temporary = `${destination}.tmp`;
  await writeFile(temporary, `${JSON.stringify(persistedRun(context), null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, destination);
  await pruneOldRuns(directory);
}

export async function checkpointWorkflowRun(context: WorkflowContext): Promise<void> {
  try {
    await persistWorkflowRun(context);
  } catch (error) {
    console.warn(`[workflow] Could not checkpoint run ${context.id}; continuing: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isPersistedRun(value: unknown): value is PersistedWorkflowRun {
  if (!value || typeof value !== "object") return false;
  const run = value as Partial<PersistedWorkflowRun>;
  return typeof run.id === "string" && typeof run.workflowName === "string" && typeof run.startedAt === "string" &&
    ["running", "succeeded", "failed", "cancelled"].includes(run.status ?? "") && Array.isArray(run.steps) &&
    run.steps.every((step) => step && typeof step.name === "string" && Number.isInteger(step.attempt) &&
      ["running", "succeeded", "skipped", "failed", "cancelled"].includes(step.status) && typeof step.startedAt === "string") &&
    !!run.metadata && typeof run.metadata === "object" && !Array.isArray(run.metadata);
}

export async function recentWorkflowRuns(limit = 10): Promise<PersistedWorkflowRun[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("Run history limit must be a positive integer");
  const directory = runsDirectory();
  let files: string[];
  try {
    files = (await readdir(directory)).filter((file) => file.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const runs = await Promise.all(files.map(async (file) => {
    try {
      const value: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
      return isPersistedRun(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }));
  return runs.filter((run): run is PersistedWorkflowRun => !!run)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, limit);
}
