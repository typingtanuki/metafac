import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Action } from "../types.js";
import { LAST_REVIEW_FEEDBACK, QUALITY_REVIEW_FEEDBACK, QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_FEEDBACK, REQUEST_REVIEW_SOURCE, REVIEW_APPROVED, REVIEW_OUTCOMES, REVIEW_RETRIES, REVIEWER_MODEL } from "../metadata.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";
import { getPiModel, type PiSelection } from "./select-model.js";
import { readOnlyReviewSessionOptions } from "./review-session-options.js";
import { workingTreeFingerprint } from "../../integrations/source-snapshot.js";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";

export const reviewFeatureAction = (
  scope: "quality" | "request" = "request",
  reviewer: typeof reviewFeature = reviewFeature,
  fingerprint: typeof workingTreeFingerprint = workingTreeFingerprint,
): Action<FactoryOptions> => ({
  name: scope === "quality" ? "Review code quality" : "Review request compliance",
  description: scope === "quality" ? "Checks code quality and adherence to repository standards." : "Checks that the implementation matches the user's request.",
  async execute(options) {
    const model = getPiModel(options.context.metadata, REVIEWER_MODEL);
    const feedbackKey = scope === "quality" ? QUALITY_REVIEW_FEEDBACK : REQUEST_REVIEW_FEEDBACK;
    const sourceKey = scope === "quality" ? QUALITY_REVIEW_SOURCE : REQUEST_REVIEW_SOURCE;
    const repositoryPath = requireRepositoryPath(options);
    const reviewedSource = await fingerprint(repositoryPath);
    const previousFeedback = options.context.metadata.get(feedbackKey);
    const priorFeedback = Array.isArray(previousFeedback) ? previousFeedback.filter((item): item is string => typeof item === "string") : [];
    const result = await reviewer(
      requireFeaturePrompt(options),
      repositoryPath,
      model,
      priorFeedback,
      scope,
    );
    const sourceUnchanged = reviewedSource === await fingerprint(repositoryPath);
    options.context.metadata.set(sourceKey, reviewedSource);
    const feedback = sourceUnchanged ? result.trim() : "CHANGES_REQUIRED: The source tree changed during review; rerun the review against a stable snapshot.";
    if (!feedback) throw new Error("Reviewer returned an empty response");
    const approved = feedback === "OK";
    options.context.metadata.set(REVIEW_APPROVED, approved);
    const priorOutcomes = options.context.metadata.get(REVIEW_OUTCOMES);
    const outcomes = Array.isArray(priorOutcomes) ? priorOutcomes.filter((item) => item && typeof item === "object" &&
      (item as { scope?: unknown }).scope === scope) : [];
    const allOutcomes = Array.isArray(priorOutcomes) ? priorOutcomes : [];
    allOutcomes.push({
      scope,
      attempt: outcomes.length + 1,
      decision: sourceUnchanged && approved ? "approved" : "changes-required",
      sourceFingerprint: reviewedSource,
      sourceStable: sourceUnchanged,
      summary: !sourceUnchanged ? "Source tree changed during review; rerun against a stable snapshot." : approved ? "Review approved." : sanitizeDiagnosticText(feedback, 500),
    });
    options.context.metadata.set(REVIEW_OUTCOMES, allOutcomes.slice(-20));
    if (!approved) {
      options.context.metadata.set(feedbackKey, [...priorFeedback, feedback]);
      options.context.metadata.set(LAST_REVIEW_FEEDBACK, feedback);
      options.context.metadata.set(REVIEW_RETRIES, Number(options.context.metadata.get(REVIEW_RETRIES) ?? 0) + 1);
    }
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
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      response += event.assistantMessageEvent.delta;
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  try {
    await session.prompt(
      `Review the current working-tree changes. ${scope === "quality" ? "Check code quality and adherence to repository standards only (readability, maintainability, conventions, and appropriate tests); do not assess whether the change fulfills the request." : `Check only whether the implementation fulfills the user's request; do not assess general code quality or standards. Request: ${prompt}`}\n\n${priorFeedback.length ? `Previous review feedback (check whether each item was actually addressed; do not repeat resolved items):\n${priorFeedback.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\n` : ""}Inspect the diff and relevant surrounding code. Reply exactly "OK" only if this review's criteria pass and outstanding feedback in this scope is addressed. Otherwise reply with "CHANGES_REQUIRED:" followed by a numbered list of specific, actionable corrections, citing file paths and exact expected behavior. Avoid vague advice and do not request work outside the original request.`,
    );
    const message = [...session.messages].reverse().find((entry) => entry.role === "assistant");
    if (!message || message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(message?.errorMessage || `Pi review ended: ${message?.stopReason ?? "no response"}`);
    }
    process.stdout.write("\n");
    return response.trim();
  } finally {
    unsubscribe();
    session.dispose();
  }
}
