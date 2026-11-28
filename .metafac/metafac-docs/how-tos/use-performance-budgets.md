---

id: "use-performance-budgets"
title: "Compare performance budgets"
revision: 2
trailingNewlines: 1
description: "How-to for Compare performance budgets; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Compare performance budgets

`metafac::performance_budgets` supports caller-provided measurements, artifact-size checks, and Android Macrobenchmark report comparisons against an explicit `PerformanceBudgetBaseline`.

- Use `compare_performance_budget` for an existing measurement. Set the baseline metric, unit, direction (`lower-is-better` or `higher-is-better`), allowed regression percentage, and non-empty environment.
- Use `check_artifact_size_budget` to measure a repository-relative regular file. The result binds the byte count to its SHA-256 digest; the baseline unit must be `bytes`.
- Use `check_android_macrobenchmark_budget` to select exactly one benchmark by name and optional class, then compare its configured metric median. The result binds to the report digest and reports sample count and Android device environment.

All three return a `PerformanceBudgetResult` with the comparison, environment differences, and measurement source. Environment differences are evidence only; they do not automatically fail the budget. These operations do not run benchmarks or generate artifacts. The caller selects baselines, authorizes project commands that produce evidence, and decides whether `passed == false` or environment drift blocks the pipeline. See the [Rust module contract](../../rust/src/performance_budgets.rs) for exact fields and validation.
