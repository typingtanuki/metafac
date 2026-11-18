import type { PluginEffect } from "../plugins/types.js";
import { validateWorkflow } from "./runner.js";
import type { Step, Workflow } from "./types.js";

export type WorkflowPreview = Readonly<{
  steps: readonly Readonly<{ name: string; gates: readonly string[]; effects: readonly PluginEffect[]; transitions: readonly string[] }>[];
  unreachableSteps: readonly string[];
  cycles: readonly (readonly string[])[];
  executionLimit: number;
}>;

function targets<T extends object>(step: Step<T>): string[] {
  if (!step.next) return [];
  return typeof step.next === "string" ? [step.next] : [step.next.onPass, step.next.onFailure];
}

/** Analyzes the declared graph and effect metadata; it never invokes a step or check. */
export function previewWorkflow<T extends object>(workflow: Workflow<T>): WorkflowPreview {
  const names = new Set(workflow.steps.map((step) => step.name));
  let unreachableSteps = [...names];
  try {
    validateWorkflow(workflow);
    unreachableSteps = [];
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!message.startsWith("Workflow has unreachable steps:")) throw error;
    unreachableSteps = message.slice("Workflow has unreachable steps:".length).split(",").map((name) => name.trim()).filter(Boolean);
  }
  const steps = new Map(workflow.steps.map((step) => [step.name, step]));
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const active: string[] = [];
  const visit = (name: string) => {
    const cycleStart = active.indexOf(name);
    if (cycleStart >= 0) {
      const cycle = active.slice(cycleStart);
      if (!cycles.some((existing) => existing.join("\0") === cycle.join("\0"))) cycles.push(cycle);
      return;
    }
    if (visited.has(name)) return;
    const step = steps.get(name);
    if (!step) return;
    active.push(name);
    for (const target of targets(step)) visit(target);
    active.pop();
    visited.add(name);
  };
  visit(workflow.startStep);
  const effectsFor = (step: Step<T>): PluginEffect[] => {
    const effects = [step.action?.describe().effects ?? []].flat().filter((effect) => effect !== "read-only");
    return [...new Set(effects)];
  };
  return Object.freeze({
    steps: Object.freeze(workflow.steps.map((step) => Object.freeze({
      name: step.name,
      gates: Object.freeze([step.preExecutionGate, step.preExecutionSwitch, step.postExecutionGate, typeof step.next === "string" ? undefined : step.next?.check].filter(Boolean).map((gate) => gate!.describe().title)),
      effects: Object.freeze(effectsFor(step)),
      transitions: Object.freeze(targets(step)),
    }))),
    unreachableSteps: Object.freeze(unreachableSteps),
    cycles: Object.freeze(cycles.map((cycle) => Object.freeze(cycle))),
    executionLimit: workflow.maxStepExecutions ?? 100,
  });
}

export type WorkflowSimulation = Readonly<{ visitedSteps: readonly string[]; status: "completed" | "needs-gate-outcome" | "cycle"; nextGate?: string }>;

/** Follows explicit routes using caller-supplied gate outcomes; never executes actions or gates. */
export function simulateWorkflow<T extends object>(workflow: Workflow<T>, gateOutcomes: Readonly<Record<string, boolean>> = {}): WorkflowSimulation {
  const steps = new Map<string, Step<T>>(workflow.steps.map((step) => [step.name, step]));
  const visitedSteps: string[] = [];
  let current: string | undefined = workflow.startStep;
  while (current) {
    if (visitedSteps.includes(current)) return Object.freeze({ visitedSteps: Object.freeze(visitedSteps), status: "cycle" });
    visitedSteps.push(current);
    const selectedStep: Step<T> = steps.get(current)!;
    if (!selectedStep.next) break;
    if (typeof selectedStep.next === "string") current = selectedStep.next;
    else {
      const gateId: string = selectedStep.next.check.id;
      const outcome: boolean | undefined = gateOutcomes[gateId];
      if (outcome === undefined) return Object.freeze({ visitedSteps: Object.freeze(visitedSteps), status: "needs-gate-outcome", nextGate: gateId });
      current = outcome ? selectedStep.next.onPass : selectedStep.next.onFailure;
    }
  }
  return Object.freeze({ visitedSteps: Object.freeze(visitedSteps), status: "completed" });
}
