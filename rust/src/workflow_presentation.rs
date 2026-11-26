//! Safe textual diagnostics and read-only projections for workflow runs.

use crate::process_diagnostics::sanitize_diagnostic_text;
use crate::workflow::{
    StepRunStatus, WorkflowDefinition, WorkflowEventType, WorkflowRunEvent, WorkflowTransition,
};
use crate::workflow_run_store::PersistedWorkflowRun;
use serde_json::Value;

fn display(value: Option<&str>, limit: usize, fallback: &str) -> String {
    value
        .map(|value| {
            sanitize_diagnostic_text(value, limit)
                .chars()
                .map(|character| {
                    if character.is_control() {
                        ' '
                    } else {
                        character
                    }
                })
                .collect::<String>()
                .trim()
                .to_owned()
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.into())
}

/// Format one progress transition without allowing unbounded or terminal-control text.
pub fn format_workflow_progress(previous: Option<&str>, current: &str, next: &str) -> String {
    format!(
        "[workflow] Progress — Previous: {} | Current: {} | Next: {}",
        display(previous, 200, "Start of workflow"),
        display(Some(current), 200, "unknown"),
        display(Some(next), 300, "unknown"),
    )
}

/// Render a caller-owned workflow graph; no workflow is loaded or executed here.
pub fn format_workflow_graph(workflow: &WorkflowDefinition) -> String {
    let steps = workflow
        .steps
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let route = match &step.next {
                None => "\n   End of workflow".to_owned(),
                Some(WorkflowTransition::Step(name)) => {
                    format!("\n   Next: {}", display(Some(name), 200, "unknown"))
                }
                Some(WorkflowTransition::Branch {
                    check,
                    on_pass,
                    on_failure,
                }) => format!(
                    "\n   If {} passes: {}; otherwise: {}",
                    display(Some(&check.title), 200, "unknown"),
                    display(Some(on_pass), 200, "unknown"),
                    display(Some(on_failure), 200, "unknown"),
                ),
            };
            format!(
                "{}. \u{1b}[1m{}\u{1b}[22m\n   {}{}",
                index + 1,
                display(Some(&step.name), 200, "unknown"),
                display(Some(&step.description), 1000, ""),
                route,
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "\u{1b}[1m{}\u{1b}[22m\n{}\n\nSteps\n{}",
        display(Some(&workflow.name), 200, "unknown"),
        display(Some(&workflow.description), 1000, ""),
        steps,
    )
}

/// Format the persisted run's core state and references for manual inspection.
pub fn format_workflow_run_detail(run: &PersistedWorkflowRun) -> String {
    let mut lines = vec![
        format!("Run {}", display(Some(&run.id), 100, "unknown")),
        format!(
            "Workflow: {}",
            display(Some(&run.workflow_name), 200, "unknown")
        ),
    ];
    if let Some(fingerprint) = &run.workflow_definition_fingerprint {
        lines.push(format!("Workflow definition: {fingerprint}"));
    }
    lines.push(format!("Status: {}", run.status));
    if let Some(policy) = &run.persistence_failure_policy {
        lines.push(format!("Persistence failure policy: {policy}"));
    }
    lines.push(format!(
        "Started: {}",
        display(Some(&run.started_at), 100, "unknown")
    ));
    if let Some(finished) = &run.finished_at {
        lines.push(format!(
            "Finished: {}",
            display(Some(finished), 100, "unknown")
        ));
    }
    if let Some(error) = &run.error {
        lines.push(format!("Error: {}", display(Some(error), 500, "unknown")));
    }
    lines.push("Steps:".into());
    if run.steps.is_empty() {
        lines.push("  none".into());
    }
    for step in &run.steps {
        let name = step.get("name").and_then(Value::as_str);
        let attempt = step.get("attempt").and_then(Value::as_u64).unwrap_or(0);
        let status = step
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let error = step.get("error").and_then(Value::as_str);
        lines.push(format!(
            "  {}#{attempt}: {status}{}",
            display(name, 200, "unknown"),
            error
                .map(|error| format!(" — {}", display(Some(error), 500, "unknown")))
                .unwrap_or_default(),
        ));
    }
    let metadata = &run.metadata;
    let bead_id = metadata
        .get("beadId")
        .and_then(Value::as_str)
        .map(|value| display(Some(value), 100, ""))
        .filter(|value| !value.is_empty());
    let task_id = metadata
        .get("taskTrackerId")
        .and_then(Value::as_str)
        .map(|value| display(Some(value), 200, ""))
        .filter(|value| !value.is_empty());
    let task_provider = metadata
        .get("taskTrackerProvider")
        .and_then(Value::as_str)
        .map(|value| display(Some(value), 100, ""))
        .filter(|value| !value.is_empty());
    let commit_id = metadata
        .get("commitId")
        .and_then(Value::as_str)
        .map(|value| display(Some(value), 100, ""))
        .filter(|value| !value.is_empty());
    let finding_ids: Vec<String> = metadata
        .get("findingBeadIds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|value| display(Some(value), 100, ""))
        .filter(|value| !value.is_empty())
        .collect();
    if bead_id.is_some() || task_id.is_some() || commit_id.is_some() || !finding_ids.is_empty() {
        lines.push("Recorded references:".into());
        if let Some(bead_id) = &bead_id {
            lines.push(format!(
                "  Bead: {bead_id}{}",
                if metadata.get("beadClosed").and_then(Value::as_bool) == Some(true) {
                    " (closed)"
                } else {
                    ""
                }
            ));
        }
        if let Some(task_id) = &task_id {
            lines.push(format!(
                "  Task tracker: {} · {task_id}{}",
                task_provider.as_deref().unwrap_or("unknown"),
                if metadata.get("taskTrackerClosed").and_then(Value::as_bool) == Some(true) {
                    " (closed)"
                } else {
                    ""
                }
            ));
        }
        if let Some(commit_id) = &commit_id {
            lines.push(format!("  Commit: {commit_id}"));
        }
        if !finding_ids.is_empty() {
            lines.push(format!("  Finding beads: {}", finding_ids.join(", ")));
        }
    }
    if let Some(outcomes) = metadata
        .get("reviewOutcomes")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
    {
        lines.push("Review outcomes:".into());
        for outcome in outcomes {
            let Some(value) = outcome.as_object() else {
                continue;
            };
            let scope = value.get("scope").and_then(Value::as_str);
            let attempt = value.get("attempt").and_then(Value::as_u64);
            let decision = value.get("decision").and_then(Value::as_str);
            if !matches!(scope, Some("quality" | "request"))
                || attempt.is_none()
                || !matches!(decision, Some("approved" | "changes-required"))
            {
                continue;
            }
            let summary = value
                .get("summary")
                .and_then(Value::as_str)
                .map(|value| display(Some(value), 500, ""))
                .filter(|value| !value.is_empty());
            let scope = scope.unwrap();
            let decision = decision.unwrap();
            lines.push(format!(
                "  {scope} review #{}: {}{}",
                attempt.unwrap(),
                decision,
                summary
                    .map(|value| format!(" — {value}"))
                    .unwrap_or_default()
            ));
        }
    }
    if let Some(attempts) = metadata
        .get("projectValidationEvidence")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
    {
        lines.push("Project validation attempts:".into());
        for attempt in attempts {
            let Some(value) = attempt.as_object() else {
                continue;
            };
            let Some(number) = value.get("attempt").and_then(Value::as_u64) else {
                continue;
            };
            let Some(checks) = value.get("checks").and_then(Value::as_array) else {
                continue;
            };
            lines.push(format!(
                "  Attempt {number}{}",
                if value.get("sourceStable").and_then(Value::as_bool) == Some(false) {
                    " (source changed during checks)"
                } else {
                    ""
                }
            ));
            for check in checks {
                let Some(item) = check.as_object() else {
                    continue;
                };
                let Some(tool) = item.get("tool").and_then(Value::as_str) else {
                    continue;
                };
                let Some(passed) = item.get("passed").and_then(Value::as_bool) else {
                    continue;
                };
                let summary = item
                    .get("summary")
                    .and_then(Value::as_str)
                    .map(|value| display(Some(value), 500, ""))
                    .filter(|value| !value.is_empty());
                lines.push(format!(
                    "    {}: {}{}",
                    display(Some(tool), 40, "unknown"),
                    if passed { "passed" } else { "failed" },
                    summary
                        .map(|value| format!(" — {value}"))
                        .unwrap_or_default()
                ));
            }
        }
    }
    lines.push("Next steps (manual; no automatic resume or changes made):".into());
    if run.status == "succeeded" {
        lines.push(
            "  No recovery action is indicated; inspect the recorded references if needed.".into(),
        );
    } else if run.workflow_name == "Implement feature" {
        if let Some(bead_id) = &bead_id {
            lines.push(format!(
                "  Inspect bead {bead_id} and the target repository state before retrying."
            ));
            if let Some(commit_id) = &commit_id {
                lines.push(format!(
                    "  Verify commit {commit_id} with git show --stat before any issue closure."
                ));
                if metadata.get("beadClosed").and_then(Value::as_bool) != Some(true) {
                    lines.push(format!("  If the commit is correct and bead {bead_id} remains open, close it manually."));
                }
            } else {
                lines.push("  Check git status and git log; a commit may have completed just before the run was interrupted.".into());
            }
        } else {
            lines.push("  Inspect the failed step and verify local or provider state before a manual retry.".into());
        }
    } else if !finding_ids.is_empty() {
        lines.push(format!(
            "  Inspect the created finding beads ({}) before deciding whether to rerun the review.",
            finding_ids.join(", ")
        ));
    } else {
        lines.push(
            "  Inspect the failed step and verify local or provider state before a manual retry."
                .into(),
        );
    }
    lines.join("\n")
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowStatusStepEvidence {
    pub step_name: String,
    pub attempt: usize,
    pub status: StepRunStatus,
    pub detail: Option<String>,
    pub failure_kind: Option<String>,
    pub routed_to: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowStatusBlocker {
    pub kind: String,
    pub step_name: Option<String>,
    pub attempt: Option<usize>,
    pub message: Option<String>,
    pub failure_kind: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowStatusProjection {
    pub run_id: Option<String>,
    pub workflow_name: Option<String>,
    pub status: String,
    pub terminal_event_observed: bool,
    pub current_step: Option<(String, Option<usize>)>,
    pub next_step_preview: Option<String>,
    pub selected_next_step: Option<String>,
    pub steps: Vec<WorkflowStatusStepEvidence>,
    pub blockers: Vec<WorkflowStatusBlocker>,
    pub warnings: Vec<String>,
    pub events_observed: usize,
    /// Always empty: event diagnostics do not grant mutation authority.
    pub next_permitted_actions: Vec<String>,
    pub suggested_actions: Vec<String>,
}

fn evidence_index(
    steps: &mut Vec<WorkflowStatusStepEvidence>,
    name: &str,
    attempt: usize,
) -> usize {
    if let Some(index) = steps
        .iter()
        .position(|step| step.step_name == name && step.attempt == attempt)
    {
        return index;
    }
    steps.push(WorkflowStatusStepEvidence {
        step_name: display(Some(name), 200, "unknown"),
        attempt,
        status: StepRunStatus::Running,
        detail: None,
        failure_kind: None,
        routed_to: None,
    });
    steps.len() - 1
}

fn suggestions(status: &str) -> Vec<String> {
    match status {
        "succeeded" => vec!["review-recorded-evidence".into()],
        "failed" | "cancelled" => vec![
            "inspect-persisted-run".into(),
            "reconcile-external-effects".into(),
        ],
        "running" => vec!["inspect-persisted-run".into()],
        _ => vec!["inspect-event-source".into()],
    }
}

/// Project one event stream into diagnostic state. The projection is never authorization.
pub fn project_workflow_status(
    events: &[WorkflowRunEvent],
) -> Result<WorkflowStatusProjection, String> {
    let Some(first) = events.first() else {
        return Ok(WorkflowStatusProjection {
            run_id: None,
            workflow_name: None,
            status: "unknown".into(),
            terminal_event_observed: false,
            current_step: None,
            next_step_preview: None,
            selected_next_step: None,
            steps: Vec::new(),
            blockers: Vec::new(),
            warnings: Vec::new(),
            events_observed: 0,
            next_permitted_actions: Vec::new(),
            suggested_actions: suggestions("unknown"),
        });
    };
    if first.run_id.trim().is_empty() || first.workflow_name.trim().is_empty() {
        return Err("Workflow status events must identify one run".into());
    }
    let mut status = "unknown".to_owned();
    let mut terminal = false;
    let mut current = None;
    let mut preview = None;
    let mut selected = None;
    let mut steps = Vec::new();
    let mut blockers: Vec<WorkflowStatusBlocker> = Vec::new();
    let mut warnings = Vec::new();
    for event in events {
        if event.run_id != first.run_id || event.workflow_name != first.workflow_name {
            return Err("Workflow status events must belong to one run".into());
        }
        let name = event.step_name.as_deref().unwrap_or("");
        let attempt = event.attempt.unwrap_or(0);
        match event.event_type {
            WorkflowEventType::WorkflowStarted => status = "running".into(),
            WorkflowEventType::WorkflowProgress => {
                if !terminal {
                    status = "running".into();
                }
                current = Some((
                    display(event.current_step_name.as_deref(), 200, "unknown"),
                    None,
                ));
                preview = Some(display(event.next.as_deref(), 300, "unknown"));
                selected = None;
            }
            WorkflowEventType::StepStarted
            | WorkflowEventType::StepSkipped
            | WorkflowEventType::StepRouted
            | WorkflowEventType::StepCompleted
            | WorkflowEventType::StepFailed
            | WorkflowEventType::StepCancelled => {
                if name.trim().is_empty() || attempt == 0 {
                    return Err("Workflow status step evidence is invalid".into());
                }
                let index = evidence_index(&mut steps, name, attempt);
                match event.event_type {
                    WorkflowEventType::StepStarted => {
                        if !terminal {
                            status = "running".into();
                        }
                        steps[index].status = StepRunStatus::Running;
                        current = Some((steps[index].step_name.clone(), Some(attempt)));
                        selected = None;
                    }
                    WorkflowEventType::StepSkipped => {
                        if !terminal {
                            status = "running".into();
                        }
                        steps[index].status = StepRunStatus::Skipped;
                        steps[index].detail =
                            event.reason.as_deref().map(|v| display(Some(v), 500, ""));
                    }
                    WorkflowEventType::StepRouted => {
                        if !terminal {
                            status = "running".into();
                        }
                        let destination = display(event.destination.as_deref(), 200, "unknown");
                        steps[index].routed_to = Some(destination.clone());
                        selected = Some(destination);
                    }
                    WorkflowEventType::StepCompleted => {
                        if !terminal {
                            status = "running".into();
                        }
                        steps[index].status = event.status.unwrap_or(StepRunStatus::Succeeded);
                        if current.as_ref().is_some_and(|(step, at)| {
                            step == &steps[index].step_name && *at == Some(attempt)
                        }) {
                            current = None;
                        }
                    }
                    WorkflowEventType::StepFailed => {
                        status = "failed".into();
                        steps[index].status = StepRunStatus::Failed;
                        steps[index].detail =
                            event.error.as_deref().map(|v| display(Some(v), 500, ""));
                        steps[index].failure_kind =
                            event.failure_kind.map(|kind| kind.as_str().to_owned());
                        blockers.clear();
                        blockers.push(WorkflowStatusBlocker {
                            kind: "step-failed".into(),
                            step_name: Some(steps[index].step_name.clone()),
                            attempt: Some(attempt),
                            message: steps[index].detail.clone(),
                            failure_kind: steps[index].failure_kind.clone(),
                        });
                    }
                    WorkflowEventType::StepCancelled => {
                        status = "cancelled".into();
                        steps[index].status = StepRunStatus::Cancelled;
                        steps[index].detail =
                            event.error.as_deref().map(|v| display(Some(v), 500, ""));
                        blockers.clear();
                        blockers.push(WorkflowStatusBlocker {
                            kind: "cancelled".into(),
                            step_name: Some(steps[index].step_name.clone()),
                            attempt: Some(attempt),
                            message: steps[index].detail.clone(),
                            failure_kind: None,
                        });
                    }
                    _ => unreachable!(),
                }
            }
            WorkflowEventType::WorkflowSucceeded => {
                status = "succeeded".into();
                terminal = true;
                current = None;
                preview = None;
                selected = None;
            }
            WorkflowEventType::WorkflowFailed | WorkflowEventType::WorkflowCancelled => {
                status = if event.event_type == WorkflowEventType::WorkflowFailed {
                    "failed"
                } else {
                    "cancelled"
                }
                .into();
                terminal = true;
                current = None;
                preview = None;
                selected = None;
                if blockers.is_empty() {
                    blockers.push(WorkflowStatusBlocker {
                        kind: if event.event_type == WorkflowEventType::WorkflowFailed {
                            "workflow-failed"
                        } else {
                            "cancelled"
                        }
                        .into(),
                        step_name: None,
                        attempt: None,
                        message: event.error.as_deref().map(|v| display(Some(v), 500, "")),
                        failure_kind: None,
                    });
                }
            }
            WorkflowEventType::PersistenceWarning => {
                if let Some(error) = event.error.as_deref() {
                    let warning = display(Some(error), 500, "");
                    if !warning.is_empty() {
                        warnings.push(warning);
                    }
                }
            }
        }
    }
    Ok(WorkflowStatusProjection {
        run_id: Some(display(Some(&first.run_id), 100, "unknown")),
        workflow_name: Some(display(Some(&first.workflow_name), 200, "unknown")),
        status: status.clone(),
        terminal_event_observed: terminal,
        current_step: current,
        next_step_preview: preview,
        selected_next_step: selected,
        steps,
        blockers,
        warnings,
        events_observed: events.len(),
        next_permitted_actions: Vec::new(),
        suggested_actions: suggestions(&status),
    })
}

#[cfg(test)]
mod tests {
    use super::{format_workflow_progress, format_workflow_run_detail, project_workflow_status};
    use crate::workflow::{WorkflowEventType, WorkflowRunEvent};
    use crate::workflow_run_store::PersistedWorkflowRun;
    use serde_json::{Map, json};

    fn event(
        event_type: WorkflowEventType,
        step_name: Option<&str>,
        attempt: Option<usize>,
    ) -> WorkflowRunEvent {
        WorkflowRunEvent {
            event_type,
            run_id: "run-1".into(),
            workflow_name: "build".into(),
            step_name: step_name.map(str::to_owned),
            attempt,
            previous_step_name: None,
            current_step_name: None,
            next: None,
            destination: None,
            status: None,
            reason: None,
            error: None,
            failure_kind: None,
            event_context: None,
        }
    }

    #[test]
    fn progress_text_sanitizes_control_text_and_applies_fallbacks() {
        assert_eq!(
            format_workflow_progress(None, "compile\nnow", "done"),
            "[workflow] Progress — Previous: Start of workflow | Current: compile now | Next: done"
        );
    }

    #[test]
    fn projection_tracks_step_and_terminal_evidence_without_authorizing_actions() {
        let events = [
            event(WorkflowEventType::WorkflowStarted, None, None),
            event(WorkflowEventType::StepStarted, Some("compile"), Some(1)),
            event(WorkflowEventType::WorkflowSucceeded, None, None),
        ];
        let projection = project_workflow_status(&events).unwrap();
        assert_eq!(projection.status, "succeeded");
        assert!(projection.terminal_event_observed);
        assert!(projection.next_permitted_actions.is_empty());
        assert_eq!(projection.suggested_actions, ["review-recorded-evidence"]);
    }

    #[test]
    fn projection_rejects_mixed_run_streams() {
        let mut events = [
            event(WorkflowEventType::WorkflowStarted, None, None),
            event(WorkflowEventType::WorkflowSucceeded, None, None),
        ];
        events[1].run_id = "run-2".into();
        assert!(
            project_workflow_status(&events)
                .unwrap_err()
                .contains("belong to one run")
        );
    }

    #[test]
    fn run_details_point_to_manual_reconciliation_without_claiming_resume() {
        let mut metadata = Map::new();
        metadata.insert("beadId".into(), json!("bd-123"));
        metadata.insert("commitId".into(), json!("abc123"));
        let run = PersistedWorkflowRun {
            id: "run-1".into(),
            workflow_name: "Implement feature".into(),
            started_at: "2025-01-01T00:00:00.000Z".into(),
            finished_at: None,
            status: "failed".into(),
            error: Some("step failed".into()),
            steps: vec![json!({"name":"commit","attempt":1,"status":"failed"})],
            metadata,
            workflow_definition_fingerprint: None,
            persistence_failure_policy: Some("best-effort".into()),
        };
        let detail = format_workflow_run_detail(&run);
        assert!(detail.contains("Inspect bead bd-123"));
        assert!(detail.contains("Verify commit abc123 with git show --stat"));
        assert!(detail.contains("manual; no automatic resume"));
    }
}
