//! Fail-closed classification of explicit operation failures.

use crate::process_diagnostics::{AgentFailureError, AgentFailureKind};
use std::error::Error;
use std::fmt;

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum RunFailureCategory {
    CodeFailure,
    EnvironmentBlocked,
    PolicyDenied,
    HumanHandoff,
    Unknown,
}
#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum RunFailureStatus {
    Actionable,
    Blocked,
    WaitingHuman,
}
#[derive(Debug, Clone, Eq, PartialEq)]
pub struct RunFailureDisposition {
    pub category: RunFailureCategory,
    pub status: RunFailureStatus,
    pub message: String,
    pub recovery_guidance: &'static str,
}

#[derive(Debug)]
pub struct HumanHandoffError {
    message: String,
}
impl HumanHandoffError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}
impl fmt::Display for HumanHandoffError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}
impl Error for HumanHandoffError {}

fn disposition(category: RunFailureCategory) -> (RunFailureStatus, &'static str) {
    match category {
        RunFailureCategory::CodeFailure => (
            RunFailureStatus::Actionable,
            "Inspect the failing source and test evidence; change code only after confirming the reproduction.",
        ),
        RunFailureCategory::EnvironmentBlocked => (
            RunFailureStatus::Blocked,
            "Restore the required tool or environment, then verify source and prior side effects before retrying.",
        ),
        RunFailureCategory::PolicyDenied => (
            RunFailureStatus::Blocked,
            "Do not retry or weaken policy. Request authorized policy review through the host.",
        ),
        RunFailureCategory::HumanHandoff => (
            RunFailureStatus::WaitingHuman,
            "Wait for an authorized human decision; do not resume automatically.",
        ),
        RunFailureCategory::Unknown => (
            RunFailureStatus::Blocked,
            "Inspect the operation and external state; classify the failure before retrying.",
        ),
    }
}

/// Maps only known typed failures; arbitrary errors remain blocked for manual inspection.
pub fn classify_run_failure(error: &(dyn Error + 'static)) -> RunFailureDisposition {
    let category = if error.is::<HumanHandoffError>() {
        RunFailureCategory::HumanHandoff
    } else if let Some(agent_error) = error.downcast_ref::<AgentFailureError>() {
        match agent_error.failure_kind {
            AgentFailureKind::TestFailure | AgentFailureKind::MalformedOutput => {
                RunFailureCategory::CodeFailure
            }
            AgentFailureKind::ToolNotFound | AgentFailureKind::Timeout => {
                RunFailureCategory::EnvironmentBlocked
            }
            AgentFailureKind::AuthorizationDenied => RunFailureCategory::PolicyDenied,
        }
    } else {
        RunFailureCategory::Unknown
    };
    let (status, recovery_guidance) = disposition(category);
    RunFailureDisposition {
        category,
        status,
        message: error.to_string(),
        recovery_guidance,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maps_explicit_errors_to_distinct_recovery_statuses() {
        let cases = [
            (
                AgentFailureKind::TestFailure,
                RunFailureCategory::CodeFailure,
                RunFailureStatus::Actionable,
            ),
            (
                AgentFailureKind::MalformedOutput,
                RunFailureCategory::CodeFailure,
                RunFailureStatus::Actionable,
            ),
            (
                AgentFailureKind::ToolNotFound,
                RunFailureCategory::EnvironmentBlocked,
                RunFailureStatus::Blocked,
            ),
            (
                AgentFailureKind::Timeout,
                RunFailureCategory::EnvironmentBlocked,
                RunFailureStatus::Blocked,
            ),
            (
                AgentFailureKind::AuthorizationDenied,
                RunFailureCategory::PolicyDenied,
                RunFailureStatus::Blocked,
            ),
        ];
        for (kind, category, status) in cases {
            let error = AgentFailureError::new(kind, "typed failure");
            let result = classify_run_failure(&error);
            assert_eq!(result.category, category);
            assert_eq!(result.status, status);
            assert_eq!(result.message, "typed failure");
            assert!(!result.recovery_guidance.is_empty());
        }
        let handoff = HumanHandoffError::new("Approval required");
        assert_eq!(
            classify_run_failure(&handoff).status,
            RunFailureStatus::WaitingHuman
        );
    }
    #[test]
    fn unknown_errors_fail_closed_for_inspection() {
        let error = std::io::Error::other("provider result uncertain");
        let result = classify_run_failure(&error);
        assert_eq!(result.category, RunFailureCategory::Unknown);
        assert_eq!(result.status, RunFailureStatus::Blocked);
        assert!(result.recovery_guidance.contains("before retrying"));
    }
}
