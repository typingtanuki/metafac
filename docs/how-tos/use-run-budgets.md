---

id: "use-run-budgets"
title: "Gate workflow continuation on run budgets"
revision: 2
trailingNewlines: 1
description: "How-to for Gate workflow continuation on run budgets; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Gate workflow continuation on run budgets

`metafac::workflow_budget::evaluate_execution_budget` compares caller-recorded elapsed time and cost with explicit limits. Both metrics must be present and within limits for `may_continue` to be true; missing usage is `Unknown` and overruns are `Exceeded`.

```rust
use metafac::workflow_budget::{
    evaluate_execution_budget, ExecutionBudgetLimits, ExecutionBudgetUsage,
};

let budget = evaluate_execution_budget(
    ExecutionBudgetLimits { max_elapsed_ms: 15.0 * 60.0 * 1_000.0, max_cost_usd: 2.5 },
    ExecutionBudgetUsage {
        elapsed_ms: Some(elapsed_since_run_start),
        cost_usd: provider_reported_cost_usd,
    },
)?;
if !budget.may_continue {
    // Pause caller-owned work and report status, missing_usage, and exceeded.
}
```

The utility does not run subprocesses, infer pricing, estimate unreported usage, or cancel in-flight work. Call it at continuation boundaries using authoritative accumulated measurements; the host owns pause/termination and accounting policy. This is a direct operation, not a workflow-step adapter.
