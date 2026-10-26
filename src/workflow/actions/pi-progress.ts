import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";

export function subscribeToPiProgress(
  session: { subscribe(listener: (event: AgentSessionEvent) => void): () => void },
  onResponse?: (delta: string) => void,
  write: (text: string) => void = (text) => { process.stdout.write(text); },
): () => void {
  let previousProgressEndedWithNewline = false;
  const writeProgress = (text: string) => {
    let compact = text.replace(/\n{2,}/g, "\n");
    if (previousProgressEndedWithNewline && compact.startsWith("\n")) compact = compact.slice(1);
    if (compact) write(compact);
    previousProgressEndedWithNewline = compact.endsWith("\n");
  };
  return session.subscribe((event) => {
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update.type === "thinking_start") writeProgress("\n[Pi] Thinking\n");
      else if (update.type === "thinking_delta") writeProgress(update.delta);
      else if (update.type === "thinking_end") writeProgress("\n");
      else if (update.type === "text_start") writeProgress("\n[Pi] Response\n");
      else if (update.type === "text_delta") {
        writeProgress(update.delta);
        onResponse?.(update.delta);
      } else if (update.type === "text_end") writeProgress("\n");
    } else if (event.type === "tool_execution_start") {
      const command = event.toolName === "bash" && typeof event.args.command === "string"
        ? `\n$ ${sanitizeDiagnosticText(event.args.command, 500).slice(0, 500)}` : "";
      writeProgress(`\n[Pi] Tool call: ${event.toolName}${command}\n`);
    } else if (event.type === "tool_execution_end") {
      writeProgress(`[Pi] Tool ${event.isError ? "failed" : "completed"}: ${event.toolName}\n`);
    }
  });
}
