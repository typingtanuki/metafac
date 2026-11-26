//! Adapter from live workflow context to the durable run-history store.

use crate::workflow::{
    PersistenceFailurePolicy, StepRunStatus, WorkflowContext, WorkflowRunPersistence,
    WorkflowRunStatus,
};
use crate::workflow_run_store::{PersistedWorkflowRun, persist_workflow_run};
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, Default)]
pub struct SystemWorkflowRunPersistence;

fn run_status(status: WorkflowRunStatus) -> &'static str {
    match status {
        WorkflowRunStatus::Running => "running",
        WorkflowRunStatus::Succeeded => "succeeded",
        WorkflowRunStatus::Failed => "failed",
        WorkflowRunStatus::Cancelled => "cancelled",
    }
}

fn step_status(status: StepRunStatus) -> &'static str {
    match status {
        StepRunStatus::Running => "running",
        StepRunStatus::Succeeded => "succeeded",
        StepRunStatus::Skipped => "skipped",
        StepRunStatus::Failed => "failed",
        StepRunStatus::Cancelled => "cancelled",
    }
}

fn policy(policy: PersistenceFailurePolicy) -> &'static str {
    match policy {
        PersistenceFailurePolicy::BestEffort => "best-effort",
        PersistenceFailurePolicy::Required => "required",
    }
}

/// Converts a runtime context into the storage boundary's explicit safe DTO.
pub fn persisted_workflow_run(context: &WorkflowContext) -> PersistedWorkflowRun {
    let steps = context
        .steps
        .iter()
        .map(|step| {
            let mut value = Map::new();
            value.insert("name".into(), Value::String(step.name.clone()));
            value.insert("attempt".into(), Value::from(step.attempt));
            value.insert(
                "status".into(),
                Value::String(step_status(step.status).into()),
            );
            value.insert("startedAt".into(), Value::String(step.started_at.clone()));
            if let Some(finished) = &step.finished_at {
                value.insert("finishedAt".into(), Value::String(finished.clone()));
            }
            if let Some(error) = &step.error {
                value.insert("error".into(), Value::String(error.clone()));
            }
            if let Some(kind) = step.failure_kind {
                value.insert("failureKind".into(), Value::String(kind.as_str().into()));
            }
            Value::Object(value)
        })
        .collect();
    let metadata: Map<String, Value> = context
        .metadata
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let workflow_definition_fingerprint = context
        .metadata
        .get(crate::workflow_metadata::WORKFLOW_DEFINITION_FINGERPRINT)
        .and_then(Value::as_str)
        .map(str::to_owned);
    PersistedWorkflowRun {
        id: context.id.clone(),
        workflow_name: context.workflow_name.clone(),
        started_at: context.started_at.clone(),
        finished_at: context.finished_at.clone(),
        status: run_status(context.status).into(),
        error: context.error.clone(),
        steps,
        metadata,
        workflow_definition_fingerprint,
        persistence_failure_policy: context
            .persistence_failure_policy
            .map(policy)
            .map(str::to_owned),
    }
}

impl WorkflowRunPersistence for SystemWorkflowRunPersistence {
    fn persist(&self, context: &WorkflowContext) -> Result<(), String> {
        persist_workflow_run(&persisted_workflow_run(context).to_value())
            .map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::persisted_workflow_run;
    use crate::workflow::{
        FailureKind, PersistenceFailurePolicy, StepRunRecord, StepRunStatus, WorkflowContext,
        WorkflowRunStatus,
    };
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn adapter_maps_runtime_fields_for_the_store_allowlist() {
        let context = WorkflowContext {
            id: "00000000-0000-4000-8000-000000000001".into(),
            workflow_name: "Build".into(),
            started_at: "2025-01-01T00:00:00.000Z".into(),
            finished_at: Some("2025-01-01T00:00:01.000Z".into()),
            status: WorkflowRunStatus::Failed,
            error: Some("failure".into()),
            steps: vec![StepRunRecord {
                name: "compile".into(),
                attempt: 1,
                status: StepRunStatus::Failed,
                started_at: "2025-01-01T00:00:00.000Z".into(),
                finished_at: Some("2025-01-01T00:00:01.000Z".into()),
                error: Some("compiler error".into()),
                failure_kind: Some(FailureKind::TestFailure),
            }],
            metadata: BTreeMap::from([
                (
                    crate::workflow_metadata::WORKFLOW_DEFINITION_FINGERPRINT.into(),
                    json!("a".repeat(64)),
                ),
                ("secret".into(), json!("never persisted")),
            ]),
            persistence_failure_policy: Some(PersistenceFailurePolicy::Required),
        };
        let run = persisted_workflow_run(&context);
        let value = run.to_value();
        assert_eq!(value["workflowDefinitionFingerprint"], "a".repeat(64));
        assert_eq!(value["persistenceFailurePolicy"], "required");
        assert_eq!(value["steps"][0]["failureKind"], "test-failure");
        assert_eq!(value["metadata"]["secret"], "never persisted");
    }
}
