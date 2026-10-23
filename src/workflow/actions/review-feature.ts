import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { selectPiModel } from "./implement-feature.js";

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
