import type { Check, CheckOptions, Workflow } from "./types.js";

async function runCheck<T extends object>(check: Check<T>, options: CheckOptions<T>, stage: string): Promise<true | string> {
  const result = await check.check(options);
  if (result !== true && (typeof result !== "string" || !result.trim())) {
    throw new Error(`Check "${check.name}" must return true or a non-empty explanation`);
  }
  if (typeof result === "string" && stage !== "switch") {
    throw new Error(`${stage} "${check.name}" failed: ${result}`);
  }
  return result;
}

function validateWorkflow<T extends object>(workflow: Workflow<T>): void {
  if (!workflow.name.trim() || !workflow.description.trim()) throw new Error("Workflow needs a name and description");
  if (!workflow.steps.length) throw new Error(`Workflow "${workflow.name}" has no steps`);

  const names = new Set<string>();
  for (const step of workflow.steps) {
    if (!step.name.trim() || !step.description.trim()) throw new Error("Every step needs a name and description");
    if (names.has(step.name)) throw new Error(`Duplicate step name: ${step.name}`);
    names.add(step.name);
    if (![step.preExecutionGate, step.preExecutionSwitch, step.action, step.postExecutionGate].some(Boolean)) {
      throw new Error(`Step "${step.name}" must define at least one gate, switch, or action`);
    }
  }
  for (const step of workflow.steps) {
    for (const dependency of step.dependsOn ?? []) {
      if (!names.has(dependency)) throw new Error(`Step "${step.name}" depends on unknown step "${dependency}"`);
    }
  }
}

export async function runWorkflow<T extends object>(workflow: Workflow<T>, input: T): Promise<void> {
  validateWorkflow(workflow);
  const options = { ...input, metadata: new Map(workflow.initialMetadata) };
  const pending = new Map(workflow.steps.map((step) => [step.name, step]));
  const completed = new Set<string>();

  while (pending.size) {
    const ready = [...pending.values()].filter((step) => (step.dependsOn ?? []).every((name) => completed.has(name)));
    if (!ready.length) throw new Error(`Workflow "${workflow.name}" contains a cycle`);

    for (const step of ready) {
      console.log(`[workflow] ${step.name}: started`);
      try {
        const checkOptions = { ...input, metadata: options.metadata } as CheckOptions<T>;
        if (step.preExecutionSwitch) {
          const result = await runCheck(step.preExecutionSwitch, checkOptions, "switch");
          if (typeof result === "string") {
            console.log(`[workflow] ${step.name}: skipped (${result})`);
            completed.add(step.name);
            pending.delete(step.name);
            continue;
          }
        }
        if (step.preExecutionGate) await runCheck(step.preExecutionGate, checkOptions, "pre-execution gate");
        if (step.action) await step.action.execute(options);
        if (step.postExecutionGate) await runCheck(step.postExecutionGate, checkOptions, "post-execution gate");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[workflow] ${step.name}: failed (${message})`);
        throw new Error(`Workflow "${workflow.name}" failed at step "${step.name}": ${message}`, { cause: error });
      }
      completed.add(step.name);
      pending.delete(step.name);
      console.log(`[workflow] ${step.name}: completed`);
    }
  }
}
