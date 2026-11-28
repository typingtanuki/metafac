#[path = "../../examples/workflows/issue-to-reviewed-pr.rs"]
mod sample;

use metafac::workflow::{
    CheckResult, WorkflowAction, WorkflowCheck, WorkflowEffect, WorkflowSchema,
};
use serde_json::{Value, json};
use std::sync::Arc;

fn evidence(source: &str) -> Value {
    json!({
        "projectValidationEvidence": {
            "sourceFingerprint": source,
            "sourceStable": true,
            "requiredChecks": ["compile", "tests"],
            "checks": [
                {"name": "compile", "status": "passed"},
                {"name": "tests", "status": "passed"}
            ]
        },
        "qualityReviewSource": source,
        "requestReviewSource": source
    })
}

#[test]
fn source_bound_gate_accepts_complete_current_evidence() {
    let current = "current-source-fingerprint";

    assert_eq!(
        sample::check_source_bound_evidence(current, &evidence(current)),
        Ok(())
    );
}

#[test]
fn source_bound_gate_rejects_missing_or_failed_required_check_evidence() {
    let current = "current-source-fingerprint";
    let mut missing = evidence(current);
    missing["projectValidationEvidence"]["checks"] = json!([
        {"name": "compile", "status": "passed"}
    ]);
    assert!(
        sample::check_source_bound_evidence(current, &missing)
            .unwrap_err()
            .contains("tests")
    );

    let mut failed = evidence(current);
    failed["projectValidationEvidence"]["checks"][1]["status"] = json!("failed");
    assert!(
        sample::check_source_bound_evidence(current, &failed)
            .unwrap_err()
            .contains("tests")
    );

    let mut unstable = evidence(current);
    unstable["projectValidationEvidence"]["sourceStable"] = json!(false);
    assert!(
        sample::check_source_bound_evidence(current, &unstable)
            .unwrap_err()
            .contains("not stable")
    );
}

#[test]
fn source_bound_gate_rejects_missing_review_fingerprints() {
    let current = "current-source-fingerprint";
    let mut missing = evidence(current);
    missing
        .as_object_mut()
        .unwrap()
        .remove("qualityReviewSource");
    assert!(
        sample::check_source_bound_evidence(current, &missing)
            .unwrap_err()
            .contains("Quality-review")
    );

    let mut missing = evidence(current);
    missing
        .as_object_mut()
        .unwrap()
        .remove("requestReviewSource");
    assert!(
        sample::check_source_bound_evidence(current, &missing)
            .unwrap_err()
            .contains("Request-compliance")
    );
}

#[test]
fn source_bound_gate_rejects_evidence_for_a_stale_source() {
    let checked_source = "source-when-reviewed";
    let current_source = "source-after-review";

    assert!(
        sample::check_source_bound_evidence(current_source, &evidence(checked_source))
            .unwrap_err()
            .contains("stale")
    );
}

fn action(id: &'static str, effect: WorkflowEffect) -> Arc<WorkflowAction> {
    let schema = WorkflowSchema::object(Vec::<String>::new(), Vec::<String>::new());
    Arc::new(
        WorkflowAction::new(
            id,
            id,
            "Test-only action with no external side effects.",
            schema.clone(),
            schema,
            |_, _, _| Box::pin(async { Ok(()) }),
        )
        .with_effects([effect]),
    )
}

fn passing_check() -> Arc<WorkflowCheck> {
    let schema = WorkflowSchema::object(Vec::<String>::new(), Vec::<String>::new());
    Arc::new(WorkflowCheck::new(
        "review-passed",
        "Review passed",
        "Test-only passing check.",
        schema.clone(),
        schema,
        |_, _| Box::pin(async { Ok(CheckResult::passed()) }),
    ))
}

fn sample_actions(pull_request_effect: WorkflowEffect) -> sample::IssueToReviewedPrActions {
    sample::IssueToReviewedPrActions {
        classify_and_confirm: action("classify", WorkflowEffect::ReadOnly),
        analyze_and_specify: action("analyze", WorkflowEffect::ReadOnly),
        implement: action("implement", WorkflowEffect::ReadOnly),
        validate: action("validate", WorkflowEffect::ReadOnly),
        review: action("review", WorkflowEffect::ReadOnly),
        review_passed: passing_check(),
        open_pull_request: action("open-pull-request", pull_request_effect),
    }
}

#[test]
fn workflow_builder_places_source_gate_before_remote_write() {
    let workflow =
        sample::create_issue_to_reviewed_pr_workflow(sample_actions(WorkflowEffect::RemoteWrite))
            .expect("valid caller-owned workflow");
    let names: Vec<_> = workflow
        .steps
        .iter()
        .map(|step| step.name.as_str())
        .collect();
    assert_eq!(
        names,
        [
            "Classify issue",
            "Analyze and specify",
            "Implement",
            "Validate",
            "Review",
            "Open pull request",
        ]
    );

    let pull_request = workflow.steps.last().expect("pull-request step");
    assert_eq!(
        pull_request
            .pre_execution_gate
            .as_ref()
            .map(|gate| gate.id.as_str()),
        Some("source-bound-pull-request-evidence")
    );
    assert!(
        pull_request
            .action
            .as_ref()
            .is_some_and(|action| action.effects.contains(&WorkflowEffect::RemoteWrite))
    );
}

#[test]
fn workflow_builder_rejects_unmarked_remote_pull_request_action() {
    let result =
        sample::create_issue_to_reviewed_pr_workflow(sample_actions(WorkflowEffect::ReadOnly));
    assert!(result.is_err());
}
