export type ExecutionBudgetLimits = Readonly<{ maxElapsedMs: number; maxCostUsd: number }>;
export type ExecutionBudgetUsage = Readonly<{ elapsedMs?: number; costUsd?: number }>;
export type ExecutionBudgetResult = Readonly<{
  status: "within-budget" | "exceeded" | "unknown";
  mayContinue: boolean;
  missingUsage: readonly ("elapsedMs" | "costUsd")[];
  exceeded: readonly ("elapsedMs" | "costUsd")[];
}>;

function finiteNonNegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${label} must be a finite non-negative number`);
  return value;
}

/** Fails closed when usage is missing; exact limits are permitted, overruns halt continuation. */
export function evaluateExecutionBudget(limits: ExecutionBudgetLimits, usage: ExecutionBudgetUsage): ExecutionBudgetResult {
  const maxElapsedMs = finiteNonNegative(limits.maxElapsedMs, "maxElapsedMs");
  const maxCostUsd = finiteNonNegative(limits.maxCostUsd, "maxCostUsd");
  const missingUsage: ("elapsedMs" | "costUsd")[] = [];
  const exceeded: ("elapsedMs" | "costUsd")[] = [];
  for (const key of ["elapsedMs", "costUsd"] as const) {
    const limit = key === "elapsedMs" ? maxElapsedMs : maxCostUsd;
    const observed = usage[key];
    if (observed === undefined) {
      missingUsage.push(key);
      continue;
    }
    if (finiteNonNegative(observed, key) > limit) exceeded.push(key);
  }
  const status = exceeded.length ? "exceeded" : missingUsage.length ? "unknown" : "within-budget";
  return Object.freeze({ status, mayContinue: status === "within-budget", missingUsage: Object.freeze(missingUsage), exceeded: Object.freeze(exceeded) });
}
