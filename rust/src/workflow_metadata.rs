//! Stable metadata keys shared by caller-owned workflow actions and checks.

use serde_json::Value;
use std::collections::BTreeMap;

pub const BEADS_ENABLED: &str = "beadsEnabled";
pub const BEAD_ID: &str = "beadId";
pub const BEAD_CLOSED: &str = "beadClosed";
pub const TASK_TRACKER_PROVIDER: &str = "taskTrackerProvider";
pub const TASK_TRACKER_ID: &str = "taskTrackerId";
pub const TASK_TRACKER_CLOSED: &str = "taskTrackerClosed";
pub const COMMIT_ID: &str = "commitId";
pub const FINDING_BEAD_IDS: &str = "findingBeadIds";
pub const FINDINGS_APPROVED: &str = "findingsApproved";
pub const PI_MODEL: &str = "piModel";
pub const DEVELOPER_MODEL: &str = "developer";
pub const REVIEWER_MODEL: &str = "reviewer";
pub const REVIEW_APPROVED: &str = "reviewApproved";
pub const QUALITY_REVIEW_FEEDBACK: &str = "qualityReviewFeedback";
pub const REQUEST_REVIEW_FEEDBACK: &str = "requestReviewFeedback";
pub const REVIEW_RETRIES: &str = "reviewRetries";
pub const LAST_REVIEW_FEEDBACK: &str = "lastReviewFeedback";
pub const PROJECT_VALIDATION_RESULTS: &str = "projectValidationResults";
pub const PROJECT_VALIDATION_RETRIES: &str = "projectValidationRetries";
pub const PROJECT_VALIDATION_FEEDBACK: &str = "projectValidationFeedback";
pub const QUALITY_REVIEW_SOURCE: &str = "qualityReviewSourceFingerprint";
pub const REQUEST_REVIEW_SOURCE: &str = "requestReviewSourceFingerprint";
pub const VALIDATED_SOURCE: &str = "validatedSourceFingerprint";
pub const PROJECT_VALIDATION_EVIDENCE: &str = "projectValidationEvidence";
pub const TECHNOLOGY_COMMAND_EVIDENCE: &str = "technologyCommandEvidence";
pub const REVIEW_OUTCOMES: &str = "reviewOutcomes";
pub const WORKFLOW_DEFINITION_FINGERPRINT: &str = "workflowDefinitionFingerprint";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModelRole {
    Developer,
    Reviewer,
}

impl ModelRole {
    const fn value(self) -> &'static str {
        match self {
            Self::Developer => DEVELOPER_MODEL,
            Self::Reviewer => REVIEWER_MODEL,
        }
    }
}

#[must_use]
pub fn pi_model_key(role: ModelRole) -> String {
    format!("{PI_MODEL}:{}", role.value())
}

fn feedback_for(metadata: &BTreeMap<String, Value>, key: &str) -> Vec<String> {
    metadata
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

/// Returns quality-review feedback followed by request-review feedback.
#[must_use]
pub fn get_review_feedback(metadata: &BTreeMap<String, Value>) -> Vec<String> {
    feedback_for(metadata, QUALITY_REVIEW_FEEDBACK)
        .into_iter()
        .chain(feedback_for(metadata, REQUEST_REVIEW_FEEDBACK))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        DEVELOPER_MODEL, ModelRole, QUALITY_REVIEW_FEEDBACK, REQUEST_REVIEW_FEEDBACK,
        get_review_feedback, pi_model_key,
    };
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn model_roles_have_independent_stable_keys_and_feedback_is_ordered_and_filtered() {
        assert_eq!(pi_model_key(ModelRole::Developer), "piModel:developer");
        assert_eq!(DEVELOPER_MODEL, "developer");
        assert_eq!(pi_model_key(ModelRole::Reviewer), "piModel:reviewer");
        let metadata = BTreeMap::from([
            (
                QUALITY_REVIEW_FEEDBACK.into(),
                json!(["quality", 1, "second"]),
            ),
            (REQUEST_REVIEW_FEEDBACK.into(), json!(["request"])),
        ]);
        assert_eq!(
            get_review_feedback(&metadata),
            ["quality", "second", "request"]
        );
        assert!(get_review_feedback(&BTreeMap::new()).is_empty());
    }
}
