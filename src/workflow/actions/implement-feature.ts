import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { PiSelection } from "./select-model.js";
import { subscribeToPiProgress } from "./pi-progress.js";

export async function implementFeature(
  prompt: string,
  repositoryPath: string,
  { model, modelRuntime }: PiSelection,
): Promise<void> {
  const { session } = await createAgentSession({
    cwd: repositoryPath,
    model,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
  });
  const unsubscribe = subscribeToPiProgress(session);

  try {
    await session.prompt(prompt);
    const message = [...session.messages].reverse().find((entry) => entry.role === "assistant");
    if (!message || message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(message?.errorMessage || `Pi implementation ended: ${message?.stopReason ?? "no response"}`);
    }
    process.stdout.write("\n");
  } finally {
    unsubscribe();
    session.dispose();
  }
}
