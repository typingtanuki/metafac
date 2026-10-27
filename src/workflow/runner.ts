import { randomUUID } from "node:crypto";
import type { ActionOptions, Check, CheckOptions, Step, StepRunRecord, Transition, Workflow, WorkflowContext } from "./types.js";
import { persistWorkflowRun } from "./run-store.js";
import { workflowDefinitionFingerprint } from "./definition-fingerprint.js";
import { WORKFLOW_DEFINITION_FINGERPRINT } from "./metadata.js";
import { formatWorkflowProgress } from "./presentation.js";

type CheckMode = "gate" | "switch" | "transition";

function assertMetadataRequirements(
  component: "Action" | "Check",
  name: string,
  requirements: readonly string[] | undefined,
  metadata: ReadonlyMap<string, unknown>,
): void {
  const missing = requirements?.filter((key) => !metadata.has(key) || metadata.get(key) === undefined) ?? [];
  if (missing.length) {
    throw new Error(`${component} "${name}" requires workflow metadata: ${missing.map((key) => `"${key}"`).join(", ")}. Supply these values before it runs.`);
  }
}

async function runCheck<T extends object>(check: Check<T>, options: CheckOptions<T>, mode: CheckMode): Promise<true | string> {
  assertMetadataRequirements("Check", check.name, check.requiresMetadata, options.context.metadata);
  const result = await check.check(options);
  if (result !== true && (typeof result !== "string" || !result.trim())) {
    throw new Error(`Check "${check.name}" must return true or a non-empty explanation`);
  }
  if (typeof result === "string" && mode === "gate") {
    throw new Error(`Gate "${check.name}" failed: ${result}`);
  }
  return result;
}

function transitionTargets<T extends object>(transition?: Transition<T>): string[] {
  if (!transition) return [];
  return typeof transition === "string" ? [transition] : [transition.onPass, transition.onFailure];
}

export function validateWorkflow<T extends object>(workflow: Workflow<T>): void {
  if (!workflow.name.trim() || !workflow.description.trim()) throw new Error("Workflow needs a name and description");
  if (!workflow.steps.length) throw new Error(`Workflow "${workflow.name}" has no steps`);
  if (!Number.isInteger(workflow.maxStepExecutions ?? 100) || (workflow.maxStepExecutions ?? 100) < 1) {
    throw new Error("Workflow maxStepExecutions must be a positive integer");
  }

  const names = new Set<string>();
  for (const step of workflow.steps) {
    if (!step.name.trim() || !step.description.trim()) throw new Error("Every step needs a name and description");
    if (names.has(step.name)) throw new Error(`Duplicate step name: ${step.name}`);
    names.add(step.name);
    if (![step.preExecutionGate, step.preExecutionSwitch, step.action, step.postExecutionGate].some(Boolean)) {
      throw new Error(`Step "${step.name}" must define at least one gate, switch, or action`);
    }
  }
  if (!names.has(workflow.startStep)) throw new Error(`Unknown workflow start step "${workflow.startStep}"`);
  for (const step of workflow.steps) {
    for (const target of transitionTargets(step.next)) {
      if (!names.has(target)) throw new Error(`Step "${step.name}" routes to unknown step "${target}"`);
    }
  }

  const steps = new Map(workflow.steps.map((step) => [step.name, step]));
  const reachable = new Set<string>();
  const pending = [workflow.startStep];
  while (pending.length) {
    const name = pending.pop()!;
    if (reachable.has(name)) continue;
    reachable.add(name);
    pending.push(...transitionTargets(steps.get(name)!.next));
  }
  const unreachable = [...names].filter((name) => !reachable.has(name));
  if (unreachable.length) throw new Error(`Workflow has unreachable steps: ${unreachable.join(", ")}`);
}

function getNextStep<T extends object>(transition?: Transition<T>): string | undefined {
  return typeof transition === "string" ? transition : undefined;
}

export async function runWorkflow<T extends object>(workflow: Workflow<T>, input: Partial<T> = {}): Promise<WorkflowContext> {
  validateWorkflow(workflow);
  const context: WorkflowContext = {
    id: randomUUID(),
    workflowName: workflow.name,
    startedAt: new Date().toISOString(),
    status: "running",
    steps: [],
    metadata: new Map(workflow.initialMetadata),
  };
  context.metadata.set(WORKFLOW_DEFINITION_FINGERPRINT, workflowDefinitionFingerprint(workflow));
  const options = { ...input, context } as ActionOptions<T>;
  const steps = new Map(workflow.steps.map((step) => [step.name, step]));
  const maxExecutions = workflow.maxStepExecutions ?? 100;
  let current: string | undefined = workflow.startStep;
  let executions = 0;
  let persistenceDisabled = false;
  let previousStepName: string | undefined;
  let currentStepName: string | undefined;
  let lastStepName: string | undefined;
  let previousToLastStep: string | undefined;

  const persist = async () => {
    if (persistenceDisabled) return;
    try {
      await persistWorkflowRun(context);
    } catch (error) {
      persistenceDisabled = true;
      console.warn(`[workflow] Could not persist run ${context.id}; continuing without history: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  await persist();
  try {
    while (current) {
      if (executions++ >= maxExecutions) throw new Error(`Workflow "${workflow.name}" exceeded ${maxExecutions} step executions`);
      const step: Step<T> = steps.get(current)!;
      const attempt = context.steps.filter((entry) => entry.name === step.name).length + 1;
      currentStepName = attempt > 1 ? `${step.name} (attempt ${attempt})` : step.name;
      const nextPreview = !step.next ? "End of workflow" : typeof step.next === "string"
        ? step.next
        : `If ${step.next.check.name} passes: ${step.next.onPass}; otherwise: ${step.next.onFailure}`;
      console.log(formatWorkflowProgress(previousStepName, currentStepName, nextPreview));
      const stepRecord: StepRunRecord = { name: step.name, attempt, status: "running", startedAt: new Date().toISOString() };
      context.steps.push(stepRecord);
      await persist();
      console.log(`[workflow] ${step.name}: started`);
      try {
        const checkOptions = () => ({ ...options, context: { ...context, metadata: context.metadata } }) as CheckOptions<T>;
        let skipped = false;
        if (step.preExecutionSwitch) {
          const result = await runCheck(step.preExecutionSwitch, checkOptions(), "switch");
          if (typeof result === "string") {
            console.log(`[workflow] ${step.name}: skipped (${result})`);
            skipped = true;
          }
        }
        if (!skipped && step.preExecutionGate) await runCheck(step.preExecutionGate, checkOptions(), "gate");
        if (!skipped && step.action) {
          assertMetadataRequirements("Action", step.action.name, step.action.requiresMetadata, context.metadata);
          await step.action.execute(options);
        }
        if (!skipped && step.postExecutionGate) await runCheck(step.postExecutionGate, checkOptions(), "gate");

        if (step.next && typeof step.next !== "string") {
          const result: true | string = await runCheck(step.next.check, checkOptions(), "transition");
          current = result === true ? step.next.onPass : step.next.onFailure;
          console.log(`[workflow] ${step.name}: routed to ${current}`);
        } else {
          current = getNextStep(step.next);
        }
        stepRecord.status = skipped ? "skipped" : "succeeded";
        stepRecord.finishedAt = new Date().toISOString();
      } catch (error) {
        stepRecord.status = error instanceof Error && error.name === "ExitPromptError" ? "cancelled" : "failed";
        stepRecord.error = error instanceof Error ? error.message : String(error);
        stepRecord.finishedAt = new Date().toISOString();
        await persist();
        if (error instanceof Error && error.name === "ExitPromptError") throw error;
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[workflow] ${step.name}: failed (${message})`);
        throw new Error(`Workflow "${workflow.name}" failed at step "${step.name}": ${message}`, { cause: error });
      }
      await persist();
      console.log(`[workflow] ${step.name}: completed`);
      previousToLastStep = previousStepName;
      lastStepName = step.name;
      previousStepName = step.name;
      currentStepName = undefined;
    }
    context.status = "succeeded";
    context.finishedAt = new Date().toISOString();
    await persist();
    console.log(formatWorkflowProgress(previousToLastStep, lastStepName ?? "unknown", "Workflow completed"));
    console.log(`[workflow] Run ${context.id}: succeeded`);
    return context;
  } catch (error) {
    context.status = error instanceof Error && error.name === "ExitPromptError" ? "cancelled" : "failed";
    context.error = error instanceof Error ? error.message : String(error);
    context.finishedAt = new Date().toISOString();
    await persist();
    console.log(formatWorkflowProgress(previousStepName, currentStepName ?? current ?? lastStepName ?? "unknown", context.status === "cancelled" ? "Workflow cancelled" : "Workflow failed"));
    console.log(`[workflow] Run ${context.id}: ${context.status}`);
    throw error;
  }
}
