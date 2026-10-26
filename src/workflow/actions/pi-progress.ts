import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { sanitizeDiagnosticText } from "../../integrations/process-diagnostics.js";

export function subscribeToPiProgress(
  session: { subscribe(listener: (event: AgentSessionEvent) => void): () => void },
  onResponse?: (delta: string) => void,
  write: (text: string) => void = (text) => { process.stdout.write(text); },
): () => void {
  return session.subscribe((event) => {
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update.type === "thinking_start") write("\n[Pi] Thinking\n");
      else if (update.type === "thinking_delta") write(update.delta);
      else if (update.type === "thinking_end") write("\n");
      else if (update.type === "text_start") write("\n[Pi] Response\n");
      else if (update.type === "text_delta") {
        write(update.delta);
        onResponse?.(update.delta);
      } else if (update.type === "text_end") write("\n");
    } else if (event.type === "tool_execution_start") {
      const command = event.toolName === "bash" && typeof event.args.command === "string"
        ? `\n$ ${sanitizeDiagnosticText(event.args.command, 500).slice(0, 500)}` : "";
      write(`\n[Pi] Tool call: ${event.toolName}${command}\n`);
    } else if (event.type === "tool_execution_end") {
      write(`[Pi] Tool ${event.isError ? "failed" : "completed"}: ${event.toolName}\n`);
    }
  });
}
