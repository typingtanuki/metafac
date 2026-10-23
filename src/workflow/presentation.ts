import type { Workflow } from "./types.js";

const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;

export function workflowChoices<T extends object>(workflows: Workflow<T>[]) {
  return workflows.map((workflow) => ({
    name: `${bold(workflow.name)} — ${workflow.description}`,
    description: workflow.description,
    value: workflow,
  }));
}

export function formatWorkflowGraph<T extends object>(workflow: Workflow<T>): string {
  const steps = workflow.steps.map((step, index) => {
    const route = !step.next
      ? "\n   End of workflow"
      : typeof step.next === "string"
        ? `\n   Next: ${step.next}`
        : `\n   If ${step.next.check.name} passes: ${step.next.onPass}; otherwise: ${step.next.onFailure}`;
    return `${index + 1}. ${bold(step.name)}\n   ${step.description}${route}`;
  });
  return `${bold(workflow.name)}\n${workflow.description}\n\nSteps\n${steps.join("\n")}`;
}
