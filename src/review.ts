import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

export async function reviewFeature(
  prompt: string,
  repositoryPath: string,
  { model, modelRuntime }: Awaited<ReturnType<typeof import("./implement.js").implementFeature>>,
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
      `Review the implementation for this request: ${prompt}\n\nInspect the repository changes. Reply exactly "OK" if the implementation is good enough. Otherwise, give concise, actionable feedback for the implementer.`,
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
