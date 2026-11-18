import { createHash } from "node:crypto";
import { z } from "zod";
import { createWorkItem, readWorkItem, type WorkItem, type WorkItemJsonValue, type WorkItemSchemas } from "./work-items.js";

const intakeRequestSchema = z.object({
  source: z.enum(["manual", "schedule", "github-issue", "github-pr-comment"]),
  idempotencyKey: z.string().trim().min(1).max(500),
  title: z.string().trim().min(1).max(300),
  request: z.string().min(1).max(16_000),
  repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional(),
  sourceUrl: z.url().max(2_000).optional(),
}).strict();
const repositorySchema = z.object({ full_name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/) });
const issueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(16_000).nullable().optional(),
  html_url: z.url().max(2_000),
});
const issueWebhookSchema = z.object({
  action: z.literal("opened"),
  repository: repositorySchema,
  issue: issueSchema,
});
const pullRequestCommentWebhookSchema = z.object({
  action: z.literal("created"),
  repository: repositorySchema,
  issue: issueSchema.extend({ pull_request: z.record(z.string(), z.unknown()) }),
  comment: z.object({ body: z.string().min(1).max(16_000) }),
});
const workItemSchemas: WorkItemSchemas<FactoryIntakeRequest, Record<string, WorkItemJsonValue>> = {
  inputs: intakeRequestSchema,
  artifacts: {},
};
export type FactoryIntakeRequest = z.infer<typeof intakeRequestSchema>;
export type FactoryIntakeAuthorizer = (request: FactoryIntakeRequest) => boolean | Promise<boolean>;
export type FactoryIntakeResult = {
  accepted: boolean;
  workItem: WorkItem<FactoryIntakeRequest, Record<string, WorkItemJsonValue>>;
};
export type GitHubWebhookIntake = {
  eventName: "issues" | "issue_comment";
  action: string;
  deliveryId: string;
  payload: unknown;
};

function deterministicId(request: FactoryIntakeRequest): string {
  const bytes = createHash("sha256")
    .update(`${request.source}\0${request.idempotencyKey}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Validates and authorizes normalized external work before durably accepting it. */
export async function acceptFactoryIntake(
  value: FactoryIntakeRequest,
  authorize: FactoryIntakeAuthorizer,
): Promise<FactoryIntakeResult> {
  const request = intakeRequestSchema.parse(value);
  let authorized: boolean;
  try {
    authorized = await authorize(request);
  } catch {
    throw new Error("Factory intake authorization failed");
  }
  if (!authorized) throw new Error("Factory intake was not authorized");

  const id = deterministicId(request);
  try {
    const workItem = await createWorkItem({
      id,
      title: request.title,
      stage: "intake",
      inputs: request,
      schemas: workItemSchemas,
    });
    return { accepted: true, workItem };
  } catch (error) {
    if (!(error instanceof Error) || !/EEXIST|file already exists/i.test(error.message)) throw error;
    const existing = await readWorkItem(id, workItemSchemas);
    if (
      existing.status !== "found" ||
      existing.item.inputs.source !== request.source ||
      existing.item.inputs.idempotencyKey !== request.idempotencyKey ||
      existing.item.inputs.title !== request.title ||
      existing.item.inputs.request !== request.request ||
      existing.item.inputs.repository !== request.repository ||
      existing.item.inputs.sourceUrl !== request.sourceUrl
    ) {
      throw new Error("Factory intake idempotency record is unavailable or inconsistent");
    }
    return { accepted: false, workItem: existing.item };
  }
}

/** Accepts an issue-opened or newly-created PR-comment GitHub webhook after caller-side signature verification. */
export async function acceptGitHubWebhook(
  input: GitHubWebhookIntake,
  authorize: FactoryIntakeAuthorizer,
): Promise<FactoryIntakeResult> {
  const deliveryId = z.string().trim().min(1).max(500).parse(input.deliveryId);
  if (input.eventName === "issues" && input.action === "opened") {
    const payload = issueWebhookSchema.parse(input.payload);
    return acceptFactoryIntake({
      source: "github-issue",
      idempotencyKey: deliveryId,
      title: payload.issue.title,
      request: payload.issue.body?.trim() || payload.issue.title,
      repository: payload.repository.full_name,
      sourceUrl: payload.issue.html_url,
    }, authorize);
  }
  if (input.eventName === "issue_comment" && input.action === "created") {
    const payload = pullRequestCommentWebhookSchema.parse(input.payload);
    return acceptFactoryIntake({
      source: "github-pr-comment",
      idempotencyKey: deliveryId,
      title: `PR #${payload.issue.number}: ${payload.issue.title}`,
      request: payload.comment.body,
      repository: payload.repository.full_name,
      sourceUrl: payload.issue.html_url,
    }, authorize);
  }
  throw new Error("Unsupported GitHub factory-intake event");
}
