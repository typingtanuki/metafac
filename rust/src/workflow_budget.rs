//! Fail-closed elapsed-time and cost budget evaluation.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExecutionBudgetLimits {
    pub max_elapsed_ms: f64,
    pub max_cost_usd: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ExecutionBudgetUsage {
    pub elapsed_ms: Option<f64>,
    pub cost_usd: Option<f64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionBudgetMetric {
    ElapsedMs,
    CostUsd,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionBudgetStatus {
    WithinBudget,
    Exceeded,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecutionBudgetResult {
    pub status: ExecutionBudgetStatus,
    pub may_continue: bool,
    pub missing_usage: Vec<ExecutionBudgetMetric>,
    pub exceeded: Vec<ExecutionBudgetMetric>,
}

fn valid(value: f64, label: &str) -> Result<(), String> {
    if !value.is_finite() || value < 0.0 {
        return Err(format!("{label} must be a finite non-negative number"));
    }
    Ok(())
}

/// Exact limit usage is allowed; unknown usage and overruns both halt continuation.
pub fn evaluate_execution_budget(
    limits: ExecutionBudgetLimits,
    usage: ExecutionBudgetUsage,
) -> Result<ExecutionBudgetResult, String> {
    valid(limits.max_elapsed_ms, "maxElapsedMs")?;
    valid(limits.max_cost_usd, "maxCostUsd")?;
    let mut missing_usage = Vec::new();
    let mut exceeded = Vec::new();
    for (metric, observed, limit) in [
        (
            ExecutionBudgetMetric::ElapsedMs,
            usage.elapsed_ms,
            limits.max_elapsed_ms,
        ),
        (
            ExecutionBudgetMetric::CostUsd,
            usage.cost_usd,
            limits.max_cost_usd,
        ),
    ] {
        match observed {
            None => missing_usage.push(metric),
            Some(value) => {
                valid(
                    value,
                    match metric {
                        ExecutionBudgetMetric::ElapsedMs => "elapsedMs",
                        ExecutionBudgetMetric::CostUsd => "costUsd",
                    },
                )?;
                if value > limit {
                    exceeded.push(metric);
                }
            }
        }
    }
    let status = if !exceeded.is_empty() {
        ExecutionBudgetStatus::Exceeded
    } else if !missing_usage.is_empty() {
        ExecutionBudgetStatus::Unknown
    } else {
        ExecutionBudgetStatus::WithinBudget
    };
    Ok(ExecutionBudgetResult {
        status,
        may_continue: status == ExecutionBudgetStatus::WithinBudget,
        missing_usage,
        exceeded,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        ExecutionBudgetLimits, ExecutionBudgetMetric, ExecutionBudgetStatus, ExecutionBudgetUsage,
        evaluate_execution_budget,
    };

    fn limits() -> ExecutionBudgetLimits {
        ExecutionBudgetLimits {
            max_elapsed_ms: 60_000.0,
            max_cost_usd: 1.0,
        }
    }

    #[test]
    fn exact_budget_limits_are_allowed_and_overruns_halt() {
        let exact = evaluate_execution_budget(
            limits(),
            ExecutionBudgetUsage {
                elapsed_ms: Some(60_000.0),
                cost_usd: Some(1.0),
            },
        )
        .unwrap();
        assert_eq!(exact.status, ExecutionBudgetStatus::WithinBudget);
        assert!(exact.may_continue);
        let over = evaluate_execution_budget(
            limits(),
            ExecutionBudgetUsage {
                elapsed_ms: Some(60_001.0),
                cost_usd: Some(1.01),
            },
        )
        .unwrap();
        assert_eq!(over.status, ExecutionBudgetStatus::Exceeded);
        assert!(!over.may_continue);
        assert_eq!(
            over.exceeded,
            [
                ExecutionBudgetMetric::ElapsedMs,
                ExecutionBudgetMetric::CostUsd
            ]
        );
    }

    #[test]
    fn missing_usage_is_unknown_not_success() {
        let result = evaluate_execution_budget(
            limits(),
            ExecutionBudgetUsage {
                elapsed_ms: Some(1.0),
                cost_usd: None,
            },
        )
        .unwrap();
        assert_eq!(result.status, ExecutionBudgetStatus::Unknown);
        assert!(!result.may_continue);
        assert_eq!(result.missing_usage, [ExecutionBudgetMetric::CostUsd]);
    }

    #[test]
    fn rejects_non_finite_or_negative_measurements() {
        assert!(
            evaluate_execution_budget(
                ExecutionBudgetLimits {
                    max_cost_usd: f64::NAN,
                    ..limits()
                },
                ExecutionBudgetUsage {
                    elapsed_ms: Some(1.0),
                    cost_usd: Some(0.0)
                }
            )
            .unwrap_err()
            .contains("finite non-negative")
        );
        assert!(
            evaluate_execution_budget(
                limits(),
                ExecutionBudgetUsage {
                    elapsed_ms: Some(-1.0),
                    cost_usd: Some(0.0)
                }
            )
            .unwrap_err()
            .contains("finite non-negative")
        );
    }
}
