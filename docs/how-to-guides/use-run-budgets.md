# Gate workflow continuation on run budgets

`evaluateExecutionBudget` compares caller-recorded elapsed time and model spend with explicit limits. It returns `within-budget` only when both measurements are present and at or below the limit. An exceeded limit is `exceeded`; absent usage is `unknown`. Both states set `mayContinue: false`, so missing provider token/cost data cannot be treated as success.

```ts
import { evaluateExecutionBudget } from "metafac/workflow/run-budget";

const budget = evaluateExecutionBudget(
  { maxElapsedMs: 15 * 60_000, maxCostUsd: 2.5 },
  { elapsedMs: elapsedSinceRunStart, costUsd: providerReportedCostUsd },
);
if (!budget.mayContinue) {
  // Pause the caller-owned work item and report budget.status and its details.
}
```

The utility does not run subprocesses, infer provider pricing, estimate unreported usage, or cancel an in-flight operation. Call it at workflow continuation boundaries using authoritative accumulated measurements; hosts own pause/termination and accounting policy.
