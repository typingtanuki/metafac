import { createHash } from "node:crypto";
import type { Check, Transition, Workflow } from "./types.js";

function checkIdentity<T extends object>(check?: Check<T>) {
  return check ? {
    name: check.name,
    description: check.description,
    requiresMetadata: check.requiresMetadata,
  } : undefined;
}

function transitionIdentity<T extends object>(transition?: Transition<T>) {
  if (!transition) return undefined;
  return typeof transition === "string" ? { target: transition } : {
    check: checkIdentity(transition.check),
    onPass: transition.onPass,
    onFailure: transition.onFailure,
  };
}

// shortcut: this fingerprints the declared graph, not function bodies; add explicit workflow versions if handler-level provenance is required.
export function workflowDefinitionFingerprint<T extends object>(workflow: Workflow<T>): string {
  const definition = {
    name: workflow.name,
    description: workflow.description,
    startStep: workflow.startStep,
    maxStepExecutions: workflow.maxStepExecutions ?? 100,
    steps: workflow.steps.map((step) => ({
      name: step.name,
      description: step.description,
      preExecutionGate: checkIdentity(step.preExecutionGate),
      preExecutionSwitch: checkIdentity(step.preExecutionSwitch),
      action: step.action ? {
        name: step.action.name,
        description: step.action.description,
        requiresMetadata: step.action.requiresMetadata,
      } : undefined,
      postExecutionGate: checkIdentity(step.postExecutionGate),
      next: transitionIdentity(step.next),
    })),
  };
  return createHash("sha256").update(JSON.stringify(definition)).digest("hex");
}
