//! Caller-owned issue-to-pull-request workflow with source-bound review gates.
//!
//! The caller supplies every operation. In particular, `open_pull_request` is
//! marked as a remote write for host authorization and is never invoked by
//! constructing or validating this graph.
use metafac::source_snapshot::working_tree_fingerprint;
use metafac::workflow::{
    CheckResult, WorkflowAction, WorkflowCheck, WorkflowDefinition, WorkflowEffect, WorkflowSchema,
    WorkflowStep, WorkflowTransition, validate_workflow,
};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

const VALIDATION_KEY: &str = "projectValidationEvidence";
const QUALITY_REVIEW_KEY: &str = "qualityReviewSource";
const REQUEST_REVIEW_KEY: &str = "requestReviewSource";

/// Caller-owned operations to execute at each stage. Their handlers remain the
/// caller's responsibility, including persisting validation and review evidence.
pub struct IssueToReviewedPrActions {
    pub classify_and_confirm: Arc<WorkflowAction>,
    pub analyze_and_specify: Arc<WorkflowAction>,
    pub implement: Arc<WorkflowAction>,
    pub validate: Arc<WorkflowAction>,
    pub review: Arc<WorkflowAction>,
    pub review_passed: Arc<WorkflowCheck>,
    pub open_pull_request: Arc<WorkflowAction>,
}

/// Builds a graph only; callers decide whether and how to execute it.
pub fn create_issue_to_reviewed_pr_workflow(
    actions: IssueToReviewedPrActions,
) -> Result<WorkflowDefinition, String> {
    if !actions
        .open_pull_request
        .effects
        .contains(&WorkflowEffect::RemoteWrite)
    {
        return Err("The pull-request action must declare its RemoteWrite effect.".into());
    }
    let source_bound_gate = Arc::new(create_source_bound_pull_request_gate());
    let stages = [
        (
            "Classify issue",
            "Confirm scope and identify the work type.",
            actions.classify_and_confirm,
            Some("Analyze and specify"),
        ),
        (
            "Analyze and specify",
            "Inspect the repository and record an implementation plan.",
            actions.analyze_and_specify,
            Some("Implement"),
        ),
        (
            "Implement",
            "Implement the agreed specification.",
            actions.implement,
            Some("Validate"),
        ),
        (
            "Validate",
            "Run selected checks and retain source-bound evidence.",
            actions.validate,
            Some("Review"),
        ),
        (
            "Review",
            "Review the implementation and record both required review fingerprints.",
            actions.review,
            None,
        ),
    ];
    let mut steps = Vec::with_capacity(stages.len() + 1);
    for (name, description, action, next) in stages {
        let mut step = WorkflowStep::new(name, description);
        step.action = Some(action);
        if let Some(next) = next {
            step.next = Some(WorkflowTransition::Step(next.into()));
        } else {
            step.post_execution_gate = Some(actions.review_passed.clone());
            step.next = Some(WorkflowTransition::Step("Open pull request".into()));
        }
        steps.push(step);
    }

    let mut open_pull_request = WorkflowStep::new(
        "Open pull request",
        "Create a pull request only after validation and review evidence matches current source.",
    );
    open_pull_request.pre_execution_gate = Some(source_bound_gate);
    open_pull_request.action = Some(actions.open_pull_request);
    steps.push(open_pull_request);

    let mut workflow = WorkflowDefinition::new(
        "Issue to reviewed pull request",
        "Caller-owned issue work, validation, review, and gated pull-request creation.",
        "Classify issue",
        steps,
    );
    workflow.max_step_executions = Some(6);
    validate_workflow(&workflow)?;
    Ok(workflow)
}

fn create_source_bound_pull_request_gate() -> WorkflowCheck {
    WorkflowCheck::new(
        "source-bound-pull-request-evidence",
        "Source-bound pull-request evidence",
        "Require successful required checks and both reviews for the unchanged source tree.",
        WorkflowSchema::object(["repositoryPath".into()], ["repositoryPath".into()]),
        WorkflowSchema::object(
            [
                VALIDATION_KEY.into(),
                QUALITY_REVIEW_KEY.into(),
                REQUEST_REVIEW_KEY.into(),
            ],
            [
                VALIDATION_KEY.into(),
                QUALITY_REVIEW_KEY.into(),
                REQUEST_REVIEW_KEY.into(),
            ],
        ),
        |input, context| {
            Box::pin(async move {
                let Some(repository_path) = input.get("repositoryPath").and_then(Value::as_str)
                else {
                    return Ok(CheckResult::failed("Repository path is required."));
                };
                let current_source = match working_tree_fingerprint(Path::new(repository_path)) {
                    Ok(fingerprint) => fingerprint,
                    Err(error) => {
                        return Ok(CheckResult::failed(format!(
                            "Could not fingerprint current source: {error}"
                        )));
                    }
                };
                match check_source_bound_evidence(&current_source, &context) {
                    Ok(()) => Ok(CheckResult::passed()),
                    Err(reason) => Ok(CheckResult::failed(reason)),
                }
            })
        },
    )
}

/// Checks caller-provided metadata with this shape:
/// `{ "projectValidationEvidence": { "sourceFingerprint": "...", "sourceStable": true,
/// "requiredChecks": ["compile"], "checks": [{"name": "compile", "status": "passed"}] },
/// "qualityReviewSource": "...", "requestReviewSource": "..." }`.
/// Caller operations must translate their validation and review results into
/// this evidence; the crate does not supply a workflow factory or default actions.
pub fn check_source_bound_evidence(current_source: &str, context: &Value) -> Result<(), String> {
    let validation = context
        .get(VALIDATION_KEY)
        .and_then(Value::as_object)
        .ok_or_else(|| "Project validation evidence is missing or malformed.".to_owned())?;
    let quality_source = context
        .get(QUALITY_REVIEW_KEY)
        .and_then(Value::as_str)
        .filter(|fingerprint| !fingerprint.trim().is_empty())
        .ok_or_else(|| "Quality-review source fingerprint is required.".to_owned())?;
    let request_source = context
        .get(REQUEST_REVIEW_KEY)
        .and_then(Value::as_str)
        .filter(|fingerprint| !fingerprint.trim().is_empty())
        .ok_or_else(|| "Request-compliance review source fingerprint is required.".to_owned())?;

    let validation_source = validation
        .get("sourceFingerprint")
        .and_then(Value::as_str)
        .filter(|fingerprint| !fingerprint.trim().is_empty())
        .ok_or_else(|| "Validation source fingerprint is required.".to_owned())?;
    if validation.get("sourceStable").and_then(Value::as_bool) != Some(true) {
        return Err("Validation source was not stable while checks ran.".into());
    }
    let required_checks = validation
        .get("requiredChecks")
        .and_then(Value::as_array)
        .filter(|checks| !checks.is_empty())
        .ok_or_else(|| "Required project checks are missing.".to_owned())?;
    let check_evidence = validation
        .get("checks")
        .and_then(Value::as_array)
        .ok_or_else(|| "Project check evidence is missing.".to_owned())?;

    for required_check in required_checks {
        let check_name = required_check
            .as_str()
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(|| "Required project check name is malformed.".to_owned())?;
        let passed = check_evidence.iter().any(|evidence| {
            evidence.get("name").and_then(Value::as_str) == Some(check_name)
                && evidence.get("status").and_then(Value::as_str) == Some("passed")
        });
        if !passed {
            return Err(format!(
                "Required project check '{check_name}' is missing or failed."
            ));
        }
    }

    if validation_source != current_source
        || quality_source != current_source
        || request_source != current_source
    {
        return Err("Validation or review evidence is stale for the current source tree.".into());
    }
    Ok(())
}

#[cfg(not(test))]
fn main() {
    println!("Host-owned workflow: inject actions and authorize RemoteWrite before running it.");
}
