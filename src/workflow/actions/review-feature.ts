import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Action } from "../types.js";
import { getReviewFeedback, PI_MODEL, REVIEW_APPROVED, REVIEW_FEEDBACK, REVIEW_RETRIES } from "../metadata.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";
import type { selectPiModel } from "./implement-feature.js";

type PiSelection = Awaited<ReturnType<typeof selectPiModel>>;

export const reviewFeatureAction: Action<FactoryOptions> = {
  name: "Review feature",
  description: "Reviews the implementation and records approval or actionable feedback for graph routing.",
  async execute(options) {
    const model = options.metadata.get(PI_MODEL) as PiSelection | undefined;
    if (!model) throw new Error("Cannot review implementation: no pi model is recorded");
    const result = await reviewFeature(
      requireFeaturePrompt(options),
      requireRepositoryPath(options),
      model,
      getReviewFeedback(options.metadata),
    );
    const feedback = result.trim();
    if (!feedback) throw new Error("Reviewer returned an empty response");
    const approved = feedback === "OK";
    options.metadata.set(REVIEW_APPROVED, approved);
    if (!approved) {
      options.metadata.set(REVIEW_FEEDBACK, [...getReviewFeedback(options.metadata), feedback]);
      options.metadata.set(REVIEW_RETRIES, Number(options.metadata.get(REVIEW_RETRIES) ?? 0) + 1);
    }
  },
};

export async function reviewFeature(
  prompt: string,
  repositoryPath: string,
  { model, modelRuntime }: Awaited<ReturnType<typeof selectPiModel>>,
  priorFeedback: string[],
): Promise<string> {
  const { session } = await createAgentSession({
    cwd: repositoryPath,
    model,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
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
      `Review the current working-tree changes for this request:\n${prompt}\n\n${priorFeedback.length ? `Previous review feedback (check whether each item was actually addressed; do not repeat resolved items):\n${priorFeedback.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\n` : ""}Inspect the diff and relevant surrounding code. Reply exactly "OK" only if the request is implemented and all outstanding feedback is addressed. Otherwise reply with "CHANGES_REQUIRED:" followed by a numbered list of specific, actionable corrections, citing file paths and exact expected behavior. Avoid vague advice and do not request work outside the original request.`,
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
