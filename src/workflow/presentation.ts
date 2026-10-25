import type { Workflow } from "./types.js";
import type { PersistedWorkflowRun } from "./run-store.js";
import { sanitizeDiagnosticText } from "../integrations/process-diagnostics.js";

const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;

export function workflowChoices<T extends object>(workflows: Workflow<T>[]) {
  return workflows.map((workflow) => ({
    name: `${bold(workflow.name)} — ${workflow.description}`,
    description: workflow.description,
    value: workflow,
  }));
}

function safeDisplay(value: unknown, maxLength = 500): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return sanitizeDiagnosticText(value, maxLength) || undefined;
}

export function formatWorkflowProgress(previous: string | undefined, current: string, next: string): string {
  return `[workflow] Progress — Previous: ${safeDisplay(previous, 200) ?? "Start of workflow"} | Current: ${safeDisplay(current, 200) ?? "unknown"} | Next: ${safeDisplay(next, 300) ?? "unknown"}`;
}

export function formatWorkflowRunDetail(run: PersistedWorkflowRun): string {
  const metadata = run.metadata;
  const lines = [
    `Run ${safeDisplay(run.id, 100) ?? "unknown"}`,
    `Workflow: ${safeDisplay(run.workflowName, 200) ?? "unknown"}`,
    ...(typeof run.workflowDefinitionFingerprint === "string" ? [`Workflow definition: ${run.workflowDefinitionFingerprint}`] : []),
    `Status: ${run.status}`,
    `Started: ${safeDisplay(run.startedAt, 100) ?? "unknown"}`,
    ...(run.finishedAt ? [`Finished: ${safeDisplay(run.finishedAt, 100) ?? "unknown"}`] : []),
    ...(run.error ? [`Error: ${safeDisplay(run.error) ?? "unknown"}`] : []),
    "Steps:",
    ...(run.steps.length ? run.steps.map((step) => {
      const error = safeDisplay(step.error);
      return `  ${safeDisplay(step.name, 200) ?? "unknown"}#${step.attempt}: ${step.status}${error ? ` — ${error}` : ""}`;
    }) : ["  none"]),
  ];
  const beadId = safeDisplay(metadata.beadId, 100);
  const taskId = safeDisplay(metadata.taskTrackerId, 200);
  const taskProvider = safeDisplay(metadata.taskTrackerProvider, 100);
  const commitId = safeDisplay(metadata.commitId, 100);
  const findingIds = Array.isArray(metadata.findingBeadIds) ? metadata.findingBeadIds.map((id) => safeDisplay(id, 100)).filter((id): id is string => !!id) : [];
  if (beadId || taskId || commitId || findingIds.length) {
    lines.push("Recorded references:");
    if (beadId) lines.push(`  Bead: ${beadId}${metadata.beadClosed === true ? " (closed)" : ""}`);
    if (taskId) lines.push(`  Task tracker: ${taskProvider ?? "unknown"} · ${taskId}${metadata.taskTrackerClosed === true ? " (closed)" : ""}`);
    if (commitId) lines.push(`  Commit: ${commitId}`);
    if (findingIds.length) lines.push(`  Finding beads: ${findingIds.join(", ")}`);
  }
  if (Array.isArray(metadata.reviewOutcomes) && metadata.reviewOutcomes.length) {
    lines.push("Review outcomes:");
    for (const outcome of metadata.reviewOutcomes) {
      if (!outcome || typeof outcome !== "object") continue;
      const value = outcome as Record<string, unknown>;
      if ((value.scope !== "quality" && value.scope !== "request") || !Number.isInteger(value.attempt) ||
          (value.decision !== "approved" && value.decision !== "changes-required")) continue;
      const summary = safeDisplay(value.summary);
      lines.push(`  ${value.scope} review #${value.attempt}: ${value.decision}${summary ? ` — ${summary}` : ""}`);
    }
  }
  if (Array.isArray(metadata.projectValidationEvidence) && metadata.projectValidationEvidence.length) {
    lines.push("Project validation attempts:");
    for (const attempt of metadata.projectValidationEvidence) {
      if (!attempt || typeof attempt !== "object") continue;
      const value = attempt as Record<string, unknown>;
      if (!Number.isInteger(value.attempt) || !Array.isArray(value.checks)) continue;
      lines.push(`  Attempt ${value.attempt}${value.sourceStable === false ? " (source changed during checks)" : ""}`);
      for (const check of value.checks) {
        if (!check || typeof check !== "object") continue;
        const item = check as Record<string, unknown>;
        const tool = safeDisplay(item.tool, 40);
        if (!tool || typeof item.passed !== "boolean") continue;
        const summary = safeDisplay(item.summary);
        lines.push(`    ${tool}: ${item.passed ? "passed" : "failed"}${summary ? ` — ${summary}` : ""}`);
      }
    }
  }
  lines.push("Next steps (manual; no automatic resume or changes made):");
  if (run.status === "succeeded") {
    lines.push("  No recovery action is indicated; inspect the recorded references if needed.");
  } else if (run.workflowName === "Implement feature" && beadId) {
    lines.push(`  Inspect bead ${beadId} and the target repository state before retrying.`);
    if (commitId) {
      lines.push(`  Verify commit ${commitId} with git show --stat before any issue closure.`);
      if (metadata.beadClosed !== true) lines.push(`  If the commit is correct and bead ${beadId} remains open, close it manually.`);
    } else {
      lines.push("  Check git status and git log; a commit may have completed just before the run was interrupted.");
    }
  } else if (findingIds.length) {
    lines.push(`  Inspect the created finding beads (${findingIds.join(", ")}) before deciding whether to rerun the review.`);
  } else {
    lines.push("  Inspect the failed step and verify local or provider state before a manual retry.");
  }
  return lines.join("\n");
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
