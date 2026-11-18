import type { FactoryQueueClient } from "./queue.js";
import type { WorkItemLookup, WorkItemSchemas } from "./work-items.js";
import { listWorkItems } from "./work-items.js";
import type { WorkItemJsonValue } from "./work-items.js";

export type FactoryFleetStatus = "queued" | "running" | "blocked" | "manual" | "completed" | "unknown";
export type FactoryFleetEntry = {
  workItemId: string;
  queueItemId?: string;
  title?: string;
  stage?: string;
  status: FactoryFleetStatus;
  stale: boolean;
  approvalIds: readonly string[];
};

/** Reads durable queue and work-item records into an operator-oriented, non-authoritative view. */
export async function readFactoryFleet<TInputs extends Record<string, WorkItemJsonValue>, TArtifacts extends Record<string, WorkItemJsonValue>>(
  queue: FactoryQueueClient,
  schemas: WorkItemSchemas<TInputs, TArtifacts>,
  now: Date = new Date(),
): Promise<readonly FactoryFleetEntry[]> {
  const [queueItems, workItems] = await Promise.all([queue.list(), listWorkItems(schemas)]);
  const records = new Map<string, WorkItemLookup<TInputs, TArtifacts>>();
  for (const record of workItems) if (record.status === "found") records.set(record.item.id, record);
  const queuedByWork = new Map(queueItems.map((item) => [item.workItemId, item]));
  const entries: FactoryFleetEntry[] = [];
  for (const record of workItems) {
    if (record.status !== "found") continue;
    const item = record.item;
    const job = queuedByWork.get(item.id);
    const pending = item.approvals.filter((approval) => approval.status === "pending");
    const stale = job?.status === "running" && Boolean(job.lease && Date.parse(job.lease.expiresAt) <= now.getTime());
    let status: FactoryFleetStatus;
    if (item.status === "completed") status = "completed";
    else if (item.status === "failed" || job?.status === "failed" || job?.status === "cancelled") status = "blocked";
    else if (item.status === "paused" || pending.length > 0) status = "manual";
    else if (!job || stale || job.status === "succeeded") status = "unknown";
    else status = job.status;
    entries.push(Object.freeze({
      workItemId: item.id,
      ...(job ? { queueItemId: job.id } : {}),
      title: item.title,
      stage: item.stage,
      status,
      stale,
      approvalIds: Object.freeze(pending.map((approval) => approval.id)),
    }));
  }
  for (const job of queueItems) {
    if (records.has(job.workItemId)) continue;
    entries.push(Object.freeze({ workItemId: job.workItemId, queueItemId: job.id, status: "unknown", stale: job.status === "running" && Boolean(job.lease && Date.parse(job.lease.expiresAt) <= now.getTime()), approvalIds: Object.freeze([]) }));
  }
  return Object.freeze(entries);
}
