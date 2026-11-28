//! Caller-owned workflow composition using the Rust crate's public graph API.
use metafac::workflow::{
    WorkflowAction, WorkflowDefinition, WorkflowEffect, WorkflowOperationError, WorkflowSchema,
    WorkflowStep, WorkflowTransition, validate_workflow,
};
use metafac::workflow_preview::{WorkflowSimulationStatus, preview_workflow, simulate_workflow};
use std::collections::BTreeMap;
use std::sync::Arc;

fn record_project_action(key: &'static str) -> Arc<WorkflowAction> {
    let input_schema = WorkflowSchema::object(["project".into()], ["project".into()]);
    let context_schema = WorkflowSchema::object(Vec::<String>::new(), Vec::<String>::new());
    Arc::new(
        WorkflowAction::new(
            format!("record-{key}"),
            "Record project context",
            "Store the caller-supplied project label in run metadata.",
            input_schema,
            context_schema,
            move |input, _, runtime| {
                let key = key.to_owned();
                Box::pin(async move {
                    let project = input
                        .get("project")
                        .cloned()
                        .ok_or_else(|| WorkflowOperationError::new("project field is required"))?;
                    runtime
                        .workflow_context
                        .lock()
                        .map_err(|_| {
                            WorkflowOperationError::new("workflow context is unavailable")
                        })?
                        .set_metadata(key, project);
                    Ok(())
                })
            },
        )
        .with_effects([WorkflowEffect::LocalWrite]),
    )
}

fn caller_graph() -> Result<WorkflowDefinition, String> {
    let mut inspect = WorkflowStep::new("Inspect", "Record caller-supplied project context.");
    inspect.action = Some(record_project_action("inspection"));
    inspect.next = Some(WorkflowTransition::Step("Review".into()));

    let mut review = WorkflowStep::new("Review", "Record reviewed project context.");
    review.action = Some(record_project_action("review"));

    let graph = WorkflowDefinition::new(
        "Caller-owned review",
        "Constructing this graph performs no work.",
        "Inspect",
        vec![inspect, review],
    );
    validate_workflow(&graph)?;
    Ok(graph)
}

fn main() -> Result<(), String> {
    let graph = caller_graph()?;
    let preview = preview_workflow(&graph)?;
    assert_eq!(preview.steps.len(), 2);
    assert!(preview.unreachable_steps.is_empty());

    let route = simulate_workflow(&graph, &BTreeMap::new())?;
    assert_eq!(route.status, WorkflowSimulationStatus::Completed);
    Ok(())
}
