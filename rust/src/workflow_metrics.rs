//! Deterministic aggregate metrics over persisted workflow-run records.

use crate::process_diagnostics::sanitize_diagnostic_text;
use crate::workflow_run_store::PersistedWorkflowRun;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct StepMetrics {
    runs: BTreeSet<String>,
    attempts: usize,
    failures: usize,
    durations_ms: Vec<i64>,
    missing_durations: usize,
}

fn duration_ms(started: Option<&str>, finished: Option<&str>) -> Option<i64> {
    let start = chrono::DateTime::parse_from_rfc3339(started?)
        .ok()?
        .timestamp_millis();
    let finish = chrono::DateTime::parse_from_rfc3339(finished?)
        .ok()?
        .timestamp_millis();
    (finish >= start).then_some(finish - start)
}

fn percent(count: usize, total: usize) -> String {
    if total == 0 {
        "unavailable".into()
    } else {
        format!("{:.1}%", count as f64 / total as f64 * 100.0)
    }
}

fn duration_summary(metric: &StepMetrics) -> String {
    if metric.missing_durations > 0 {
        return format!(
            "unavailable ({}/{} durations available)",
            metric.durations_ms.len(),
            metric.attempts
        );
    }
    let total: i64 = metric.durations_ms.iter().sum();
    let average = total as f64 / metric.durations_ms.len() as f64;
    format!(
        "{:.1}s total, {:.1}s average",
        total as f64 / 1000.0,
        average / 1000.0
    )
}

/// Format outcome counts, per-step failure/retry counts, and complete duration evidence.
pub fn format_workflow_metrics(runs: &[PersistedWorkflowRun], label: &str) -> String {
    if runs.is_empty() {
        return format!("{label}\nNo workflow runs to report.");
    }
    let outcomes = ["succeeded", "failed", "cancelled", "running"];
    let mut outcome_counts = BTreeMap::<&str, usize>::new();
    let mut metrics = BTreeMap::<String, StepMetrics>::new();
    let mut executions_by_run = BTreeMap::<String, BTreeMap<String, usize>>::new();
    for run in runs {
        *outcome_counts.entry(run.status.as_str()).or_default() += 1;
        let per_run = executions_by_run.entry(run.id.clone()).or_default();
        for record in &run.steps {
            let name = record
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let step = metrics.entry(name.to_owned()).or_default();
            step.runs.insert(run.id.clone());
            step.attempts += 1;
            if record.get("status").and_then(Value::as_str) == Some("failed") {
                step.failures += 1;
            }
            *per_run.entry(name.to_owned()).or_default() += 1;
            match duration_ms(
                record.get("startedAt").and_then(Value::as_str),
                record.get("finishedAt").and_then(Value::as_str),
            ) {
                Some(duration) => step.durations_ms.push(duration),
                None => step.missing_durations += 1,
            }
        }
    }
    let mut retries = BTreeMap::<String, usize>::new();
    for per_run in executions_by_run.values() {
        for (name, count) in per_run {
            *retries.entry(name.clone()).or_default() += count.saturating_sub(1);
        }
    }
    let mut lines = vec![
        label.to_owned(),
        format!("Runs: {}", runs.len()),
        "Outcomes:".into(),
    ];
    for outcome in outcomes {
        let count = outcome_counts.get(outcome).copied().unwrap_or_default();
        lines.push(format!(
            "  {outcome}: {count} ({})",
            percent(count, runs.len())
        ));
    }
    lines.push("Step metrics:".into());
    if metrics.is_empty() {
        lines.push("  none".into());
    }
    for (name, metric) in metrics {
        let display_name = sanitize_diagnostic_text(&name, 200);
        let display_name = if display_name.is_empty() {
            "unknown"
        } else {
            &display_name
        };
        lines.push(format!(
            "  {display_name}: runs {}, attempts {}, retries {}, failures {}, duration {}",
            metric.runs.len(),
            metric.attempts,
            retries.get(&name).copied().unwrap_or_default(),
            metric.failures,
            duration_summary(&metric),
        ));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::format_workflow_metrics;
    use crate::workflow_run_store::PersistedWorkflowRun;
    use serde_json::{Map, json};

    fn run(id: &str, status: &str, steps: Vec<serde_json::Value>) -> PersistedWorkflowRun {
        PersistedWorkflowRun {
            id: id.into(),
            workflow_name: "build".into(),
            started_at: "2025-01-01T00:00:00.000Z".into(),
            finished_at: None,
            status: status.into(),
            error: None,
            steps,
            metadata: Map::new(),
            workflow_definition_fingerprint: None,
            persistence_failure_policy: None,
        }
    }

    #[test]
    fn aggregates_retries_failures_durations_and_unavailable_outcomes() {
        let runs = [
            run(
                "run-1",
                "succeeded",
                vec![
                    json!({"name":"compile","attempt":1,"status":"succeeded","startedAt":"2025-01-01T00:00:00Z","finishedAt":"2025-01-01T00:00:02Z"}),
                    json!({"name":"compile","attempt":2,"status":"failed","startedAt":"2025-01-01T00:00:00Z"}),
                ],
            ),
            run(
                "run-2",
                "failed",
                vec![
                    json!({"name":"compile","attempt":1,"status":"succeeded","startedAt":"2025-01-01T00:00:00Z","finishedAt":"2025-01-01T00:00:01Z"}),
                ],
            ),
        ];
        let text = format_workflow_metrics(&runs, "History");
        assert!(text.contains("succeeded: 1 (50.0%)"));
        assert!(text.contains("compile: runs 2, attempts 3, retries 1, failures 1"));
        assert!(text.contains("unavailable (2/3 durations available)"));
    }

    #[test]
    fn empty_run_history_has_an_actionable_message() {
        assert_eq!(
            format_workflow_metrics(&[], "History"),
            "History\nNo workflow runs to report."
        );
    }
}
