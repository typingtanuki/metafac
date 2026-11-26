//! Privacy-preserving deterministic trace projection for workflow events.

use crate::workflow::{WorkflowEventType, WorkflowRunEvent};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowTraceRecord {
    pub trace_id: String,
    pub span_id: String,
    pub parent_span_id: Option<String>,
    pub name: String,
    pub workflow_name: String,
    pub event_type: String,
    pub step_name: Option<String>,
    pub attempt: Option<usize>,
    pub status: &'static str,
    pub failure_kind: Option<String>,
    pub error_present: bool,
}

pub trait WorkflowTraceSink {
    fn record(&mut self, record: WorkflowTraceRecord);
}

fn safe_name(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | ':' | '-') {
                character
            } else {
                '_'
            }
        })
        .take(200)
        .collect()
}

fn derived_id(value: &str) -> String {
    let digest = Sha256::digest(value.as_bytes());
    format!(
        "{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]
    )
}

fn event_name(event: WorkflowEventType) -> &'static str {
    match event {
        WorkflowEventType::WorkflowStarted => "workflow.started",
        WorkflowEventType::WorkflowProgress => "workflow.progress",
        WorkflowEventType::StepStarted => "step.started",
        WorkflowEventType::StepSkipped => "step.skipped",
        WorkflowEventType::StepRouted => "step.routed",
        WorkflowEventType::StepCompleted => "step.completed",
        WorkflowEventType::StepFailed => "step.failed",
        WorkflowEventType::StepCancelled => "step.cancelled",
        WorkflowEventType::WorkflowSucceeded => "workflow.succeeded",
        WorkflowEventType::WorkflowFailed => "workflow.failed",
        WorkflowEventType::WorkflowCancelled => "workflow.cancelled",
        WorkflowEventType::PersistenceWarning => "persistence.warning",
    }
}

fn status(event: WorkflowEventType) -> &'static str {
    match event {
        WorkflowEventType::StepFailed
        | WorkflowEventType::StepCancelled
        | WorkflowEventType::WorkflowFailed
        | WorkflowEventType::WorkflowCancelled => "error",
        WorkflowEventType::StepCompleted
        | WorkflowEventType::StepSkipped
        | WorkflowEventType::WorkflowSucceeded => "ok",
        _ => "unset",
    }
}

pub fn export_workflow_event(event: &WorkflowRunEvent, sink: &mut impl WorkflowTraceSink) {
    let run_span = derived_id(&format!("run:{}", event.run_id));
    let step_name = event
        .step_name
        .as_deref()
        .filter(|name| !name.is_empty())
        .map(safe_name);
    let span_id = if let Some(step) = step_name.as_deref() {
        derived_id(&format!(
            "{}:{}:{}",
            event.run_id,
            step,
            event.attempt.unwrap_or(0)
        ))
    } else {
        run_span.clone()
    };
    let has_step = step_name.is_some();
    sink.record(WorkflowTraceRecord {
        trace_id: event.run_id.clone(),
        span_id,
        parent_span_id: has_step.then_some(run_span),
        name: event_name(event.event_type).into(),
        workflow_name: safe_name(&event.workflow_name),
        event_type: event_name(event.event_type).into(),
        step_name,
        attempt: event.attempt,
        status: status(event.event_type),
        failure_kind: event.failure_kind.map(|kind| kind.as_str().into()),
        error_present: event.error.is_some(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::{FailureKind, StepRunStatus};

    fn event(kind: WorkflowEventType) -> WorkflowRunEvent {
        WorkflowRunEvent {
            event_type: kind,
            run_id: "run-1".into(),
            workflow_name: "b uild!".into(),
            step_name: Some("compile secret".into()),
            attempt: Some(2),
            previous_step_name: None,
            current_step_name: None,
            next: None,
            destination: None,
            status: Some(StepRunStatus::Failed),
            reason: Some("private".into()),
            error: Some("secret error".into()),
            failure_kind: Some(FailureKind::Timeout),
            event_context: None,
        }
    }

    #[derive(Default)]
    struct Sink(Vec<WorkflowTraceRecord>);

    impl WorkflowTraceSink for Sink {
        fn record(&mut self, record: WorkflowTraceRecord) {
            self.0.push(record);
        }
    }

    #[test]
    fn exports_correlated_sanitized_records_without_payload() {
        let mut sink = Sink::default();
        export_workflow_event(&event(WorkflowEventType::StepFailed), &mut sink);
        let record = &sink.0[0];
        assert_eq!(record.trace_id, "run-1");
        assert_eq!(record.span_id, "4045c4b648d588ef");
        assert_eq!(record.parent_span_id.as_deref(), Some("cef38b0fc7db4161"));
        assert_eq!(record.workflow_name, "b_uild_");
        assert_eq!(record.step_name.as_deref(), Some("compile_secret"));
        assert_eq!(record.name, "step.failed");
        assert!(record.error_present);
        let text = format!("{record:?}");
        assert!(!text.contains("secret error"));
        assert!(!text.contains("private"));
    }

    #[test]
    fn classifies_workflow_events_and_bounds_names() {
        let mut e = event(WorkflowEventType::WorkflowSucceeded);
        e.step_name = None;
        e.workflow_name = "x".repeat(300);
        let mut sink = Sink::default();
        export_workflow_event(&e, &mut sink);
        assert_eq!(sink.0[0].status, "ok");
        assert_eq!(sink.0[0].workflow_name.len(), 200);
        assert!(sink.0[0].parent_span_id.is_none());
        assert_eq!(status(WorkflowEventType::WorkflowCancelled), "error");
        assert_eq!(status(WorkflowEventType::StepRouted), "unset");
        assert_eq!(
            event_name(WorkflowEventType::PersistenceWarning),
            "persistence.warning"
        );
    }
}
