import type { PersistedWorkflowRun } from "./run-store.js";
import { sanitizeDiagnosticText } from "../integrations/process-diagnostics.js";

const OUTCOMES = ["succeeded", "failed", "cancelled", "running"] as const;
type Outcome = typeof OUTCOMES[number];
type StepMetrics = { name: string; runs: Set<string>; attempts: number; failures: number; durations: number[]; missingDurations: number };

function durationMs(startedAt: string, finishedAt?: string): number | undefined {
  if (!finishedAt) return undefined;
  const start = Date.parse(startedAt);
  const finish = Date.parse(finishedAt);
  return Number.isFinite(start) && Number.isFinite(finish) && finish >= start ? finish - start : undefined;
}

function rate(count: number, total: number): string {
  return total ? `${(count / total * 100).toFixed(1)}%` : "unavailable";
}

function durationSummary(step: StepMetrics): string {
  const total = step.durations.reduce((sum, value) => sum + value, 0);
  if (step.missingDurations) return `unavailable (${step.durations.length}/${step.attempts} durations available)`;
  return `${(total / 1000).toFixed(1)}s total, ${(total / step.durations.length / 1000).toFixed(1)}s average`;
}

export function formatWorkflowMetrics(runs: PersistedWorkflowRun[], label = "Recent workflow runs"): string {
  if (!runs.length) return `${label}\nNo workflow runs to report.`;
  const outcomes: Record<Outcome, number> = { succeeded: 0, failed: 0, cancelled: 0, running: 0 };
  const steps = new Map<string, StepMetrics>();
  const executionsByRun = new Map<string, Map<string, number>>();

  for (const run of runs) {
    outcomes[run.status]++;
    let perRun = executionsByRun.get(run.id);
    if (!perRun) executionsByRun.set(run.id, perRun = new Map());
    for (const record of run.steps) {
      let metric = steps.get(record.name);
      if (!metric) steps.set(record.name, metric = { name: record.name, runs: new Set(), attempts: 0, failures: 0, durations: [], missingDurations: 0 });
      metric.runs.add(run.id);
      metric.attempts++;
      if (record.status === "failed") metric.failures++;
      perRun.set(record.name, (perRun.get(record.name) ?? 0) + 1);
      const elapsed = durationMs(record.startedAt, record.finishedAt);
      if (elapsed === undefined) metric.missingDurations++;
      else metric.durations.push(elapsed);
    }
  }

  const retries = new Map<string, number>();
  for (const perRun of executionsByRun.values()) {
    for (const [name, count] of perRun) retries.set(name, (retries.get(name) ?? 0) + Math.max(0, count - 1));
  }
  const lines = [label, `Runs: ${runs.length}`, "Outcomes:"];
  for (const outcome of OUTCOMES) lines.push(`  ${outcome}: ${outcomes[outcome]} (${rate(outcomes[outcome], runs.length)})`);
  lines.push("Step metrics:");
  if (!steps.size) lines.push("  none");
  else {
    for (const metric of [...steps.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = sanitizeDiagnosticText(metric.name, 200) || "unknown";
      lines.push(`  ${name}: runs ${metric.runs.size}, attempts ${metric.attempts}, retries ${retries.get(metric.name) ?? 0}, failures ${metric.failures}, duration ${durationSummary(metric)}`);
    }
  }
  return lines.join("\n");
}
