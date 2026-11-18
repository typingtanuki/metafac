import { AgentFailureError } from "../integrations/process-diagnostics.js";

export type RunFailureCategory = "code-failure" | "environment-blocked" | "policy-denied" | "human-handoff" | "unknown";
export type RunFailureStatus = "actionable" | "blocked" | "waiting-human";
export type RunFailureDisposition = Readonly<{ category: RunFailureCategory; status: RunFailureStatus; message: string; recoveryGuidance: string }>;

export class HumanHandoffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HumanHandoffError";
  }
}

const guidance: Readonly<Record<RunFailureCategory, { status: RunFailureStatus; recovery: string }>> = Object.freeze({
  "code-failure": { status: "actionable", recovery: "Inspect the failing source and test evidence; change code only after confirming the reproduction." },
  "environment-blocked": { status: "blocked", recovery: "Restore the required tool or environment, then verify source and prior side effects before retrying." },
  "policy-denied": { status: "blocked", recovery: "Do not retry or weaken policy. Request authorized policy review through the host." },
  "human-handoff": { status: "waiting-human", recovery: "Wait for an authorized human decision; do not resume automatically." },
  unknown: { status: "blocked", recovery: "Inspect the operation and external state; classify the failure before retrying." },
});

/** Maps only explicit typed failures; unknown errors fail closed to manual inspection. */
export function classifyRunFailure(error: unknown): RunFailureDisposition {
  let category: RunFailureCategory = "unknown";
  if (error instanceof HumanHandoffError) category = "human-handoff";
  else if (error instanceof AgentFailureError) {
    if (error.failureKind === "test-failure" || error.failureKind === "malformed-output") category = "code-failure";
    else if (error.failureKind === "tool-not-found" || error.failureKind === "timeout") category = "environment-blocked";
    else if (error.failureKind === "authorization-denied") category = "policy-denied";
  }
  const disposition = guidance[category];
  const message = error instanceof Error ? error.message : "Unclassified operation failure";
  return Object.freeze({ category, status: disposition.status, message, recoveryGuidance: disposition.recovery });
}
