import { select } from "@inquirer/prompts";
import { createAgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

export async function selectModel() {
  const modelRuntime = await ModelRuntime.create();
  const models = await modelRuntime.getAvailable();
  if (!models.length) throw new Error("No pi models with configured credentials are available");
  const model = await select({
    message: "Choose a pi model",
    choices: models.map((model) => ({
      name: `${model.provider}/${model.id}`,
      value: model,
    })),
  });
  return { model, modelRuntime };
}

export async function implementFeature(
  prompt: string,
  repositoryPath: string,
  { model, modelRuntime }: Awaited<ReturnType<typeof selectModel>>,
) {
  const { session } = await createAgentSession({
    cwd: repositoryPath,
    model,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
  });
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  try {
    await session.prompt(prompt);
    const message = [...session.messages].reverse().find((entry) => entry.role === "assistant");
    if (!message || message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(message?.errorMessage || `Pi implementation ended: ${message?.stopReason ?? "no response"}`);
    }
    process.stdout.write("\n");
    return { model, modelRuntime };
  } finally {
    unsubscribe();
    session.dispose();
  }
}
