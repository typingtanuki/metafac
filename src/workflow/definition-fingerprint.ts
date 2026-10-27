import { createHash } from "node:crypto";
import { pluginSchemaToJsonSchema } from "../plugins/schema.js";
import type { Action, Check, Transition, Workflow } from "./types.js";

function checkIdentity(check?: Check<object, any, any>) {
  return check ? {
    id: check.id,
    description: check.describe(),
    inputSchema: pluginSchemaToJsonSchema(check.inputSchema, `check '${check.id}' inputSchema`),
    contextSchema: pluginSchemaToJsonSchema(check.contextSchema, `check '${check.id}' contextSchema`),
  } : undefined;
}

function actionIdentity(action?: Action<object, any, any>) {
  return action ? {
    id: action.id,
    description: action.describe(),
    inputSchema: pluginSchemaToJsonSchema(action.inputSchema, `action '${action.id}' inputSchema`),
    contextSchema: pluginSchemaToJsonSchema(action.contextSchema, `action '${action.id}' contextSchema`),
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
      action: actionIdentity(step.action),
      postExecutionGate: checkIdentity(step.postExecutionGate),
      next: transitionIdentity(step.next),
    })),
  };
  return createHash("sha256").update(JSON.stringify(definition)).digest("hex");
}
