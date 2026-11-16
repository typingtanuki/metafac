import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_FEEDBACK, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED, REVIEW_OUTCOMES, REVIEW_RETRIES, REVIEWER_MODEL, piModelKey } from "../metadata.js";
import { getPiModel, piModelContextSchema, type PiSelection } from "./select-model.js";
import { readOnlyReviewSessionOptions } from "./review-session-options.js";
import { workingTreeFingerprint } from "../../integrations/source-snapshot.js";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";
import { subscribeToPiProgress } from "./pi-progress.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({
  prompt: z.string().optional().describe("Optional feature prompt to evaluate."),
  repositoryPath: z.string().optional().describe("Optional path to the project repository."),
  commitPaths: z.array(z.string().describe("A path selected for committing.")).optional().describe("Optional paths selected for committing."),
}).describe("Optional workflow inputs for reviewing feature implementation.");
const contextSchema = z.object({
  repositoryPath: z.string().optional().describe("Repository path available from workflow context."),
  featurePrompt: z.string().optional().describe("Feature requirements prompt being reviewed."),
  [piModelKey(REVIEWER_MODEL)]: piModelContextSchema.describe("Selected model context used for review."),
  [QUALITY_REVIEW_FEEDBACK]: z.array(z.string().describe("Feedback from a quality review attempt.")).optional().describe("Optional feedback from quality review attempts."),
  [REQUEST_REVIEW_FEEDBACK]: z.array(z.string().describe("Feedback from a request review attempt.")).optional().describe("Optional feedback from request review attempts."),
  [QUALITY_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint associated with the quality review."),
  [REQUEST_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint associated with the request review."),
  [REVIEW_OUTCOMES]: z.array(z.object({
    scope: z.enum(["quality", "request"]).describe("Review category."),
    attempt: z.number().describe("One-based review attempt number."),
    decision: z.enum(["approved", "changes-required"]).describe("Outcome of the review attempt."),
    sourceFingerprint: z.string().describe("Fingerprint of the source reviewed."),
    sourceStable: z.boolean().describe("Whether the source remained unchanged during review."),
    summary: z.string().describe("Summary of the review outcome."),
  }).describe("Outcome record for one review attempt.")).optional().describe("Optional history of review outcomes."),
  [REVIEW_RETRIES]: z.number().optional().describe("Optional number of review retries recorded."),
}).describe("Context containing feature review inputs and prior review state.");

export const reviewFeatureAction = (
  scope: "quality" | "request" = "request",
  reviewer: typeof reviewFeature = reviewFeature,
  fingerprint: typeof workingTreeFingerprint = workingTreeFingerprint,
): Action<FactoryOptions, typeof inputSchema, typeof contextSchema> => ({
  id: `review-${scope}`,
  inputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    const title = scope === "quality" ? "Review code quality" : "Review request compliance";
    const description = scope === "quality" ? "Checks code quality and adherence to repository standards." : "Checks that the implementation matches the user's request.";
    return { title, summary: description, description, resultSchema: { type: "null" }, effects: ["read-only"], credentials: [], requiredTools: [] };
  },
  async run(input, context, runtime) {
    if (!runtime) throw new Error("Feature review requires workflow runtime context");
    const repositoryPath = input.repositoryPath ?? context.repositoryPath;
    const featurePrompt = input.prompt ?? context.featurePrompt;
    if (!repositoryPath?.trim()) throw new Error("Repository path is missing");
    if (!featurePrompt?.trim()) throw new Error("Feature prompt is missing");
    const model = getPiModel(runtime.workflowContext.metadata, REVIEWER_MODEL);
    const metadata = runtime.workflowContext.metadata;
    const feedbackKey = scope === "quality" ? QUALITY_REVIEW_FEEDBACK : REQUEST_REVIEW_FEEDBACK;
    const sourceKey = scope === "quality" ? QUALITY_REVIEW_SOURCE : REQUEST_REVIEW_SOURCE;
    metadata.delete(sourceKey);
    const reviewedSource = await fingerprint(repositoryPath);
    const previousFeedback = scope === "quality" ? context[QUALITY_REVIEW_FEEDBACK] : context[REQUEST_REVIEW_FEEDBACK];
    const priorFeedback = Array.isArray(previousFeedback) ? previousFeedback : [];
    const result = await reviewer(featurePrompt, repositoryPath, model, priorFeedback, scope);
    const sourceUnchanged = reviewedSource === await fingerprint(repositoryPath);
    const feedback = sourceUnchanged ? result.trim() : "CHANGES_REQUIRED: The source tree changed during review; rerun the review against a stable snapshot.";
    if (!feedback) throw new Error("Reviewer returned an empty response");
    const approved = feedback === "OK";
    if (approved) metadata.set(sourceKey, reviewedSource);
    metadata.set(REVIEW_APPROVED, approved);
    const priorOutcomes = context[REVIEW_OUTCOMES];
    const outcomes = priorOutcomes?.filter((item) => item.scope === scope) ?? [];
    const allOutcomes = [...(Array.isArray(priorOutcomes) ? priorOutcomes : [])];
    allOutcomes.push({
      scope,
      attempt: outcomes.length + 1,
      decision: sourceUnchanged && approved ? "approved" : "changes-required",
      sourceFingerprint: reviewedSource,
      sourceStable: sourceUnchanged,
      summary: !sourceUnchanged ? "Source tree changed during review; rerun against a stable snapshot." : approved ? "Review approved." : sanitizeDiagnosticText(feedback, 500),
    });
    metadata.set(REVIEW_OUTCOMES, allOutcomes.slice(-20));
    if (!approved) {
      const existingFeedback = scope === "quality" ? context[QUALITY_REVIEW_FEEDBACK] : context[REQUEST_REVIEW_FEEDBACK];
      metadata.set(feedbackKey, [...(existingFeedback ?? []), feedback]);
      metadata.set(LAST_REVIEW_FEEDBACK, feedback);
      metadata.set(REVIEW_RETRIES, Number(context[REVIEW_RETRIES] ?? 0) + 1);
    }
    return null;
  },
});

export async function reviewFeature(
  prompt: string,
  repositoryPath: string,
  { model, modelRuntime }: PiSelection,
  priorFeedback: string[],
  scope: "quality" | "request" = "request",
): Promise<string> {
  const { session } = await createAgentSession({
    cwd: repositoryPath,
    model,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
    ...readOnlyReviewSessionOptions,
  });
  let response = "";
  const unsubscribe = subscribeToPiProgress(session, (delta) => { response += delta; });

  try {
    await session.prompt(
      `Review the current working-tree changes. ${scope === "quality" ? "Check code quality and adherence to repository standards only (readability, maintainability, conventions, and appropriate tests); do not assess whether the change fulfills the request." : `Check only whether the implementation fulfills the user's request; do not assess general code quality or standards. Request: ${prompt}`}\n\n${priorFeedback.length ? `Previous review feedback (check whether each item was actually addressed; do not repeat resolved items):\n${priorFeedback.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\n` : ""}Inspect the diff and relevant surrounding code. Reply exactly "OK" only if this review's criteria pass and outstanding feedback in this scope is addressed. Otherwise reply with "CHANGES_REQUIRED:" followed by a numbered list of specific, actionable corrections, citing file paths and exact expected behavior. Avoid vague advice and do not request work outside the original request.`,
    );
    const message = [...session.messages].reverse().find((entry) => entry.role === "assistant");
    if (!message || message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(message?.errorMessage || `Pi review ended: ${message?.stopReason ?? "no response"}`);
    }
    return response.trim();
  } finally {
    unsubscribe();
    session.dispose();
  }
}
