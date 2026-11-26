//! Validated attempt history and outcome classification for flaky tests.

use chrono::DateTime;

const MAX_ATTEMPTS: usize = 100;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttemptOutcome {
    Passed,
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TestAttempt {
    pub attempt: usize,
    pub outcome: AttemptOutcome,
    pub started_at: String,
    pub duration_ms: f64,
    pub failure_evidence: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TestHistoryClassification {
    Passed,
    Failed,
    Flaky,
    Unknown,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FlakyTestHistory {
    pub test_id: String,
    pub environment_id: String,
    pub attempts: Vec<TestAttempt>,
    pub classification: TestHistoryClassification,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FlakyHistoryError {
    EmptyTestId,
    EmptyEnvironmentId,
    TooManyAttempts,
    InvalidAttemptNumber {
        index: usize,
        expected: usize,
        actual: usize,
    },
    InvalidStartTime {
        index: usize,
    },
    InvalidDuration {
        index: usize,
    },
    MissingFailureEvidence {
        index: usize,
    },
}

fn classify(attempts: &[TestAttempt]) -> TestHistoryClassification {
    let passed = attempts
        .iter()
        .any(|attempt| attempt.outcome == AttemptOutcome::Passed);
    let failed = attempts
        .iter()
        .any(|attempt| attempt.outcome == AttemptOutcome::Failed);
    match (passed, failed) {
        (false, false) => TestHistoryClassification::Unknown,
        (true, true) => TestHistoryClassification::Flaky,
        (true, false) => TestHistoryClassification::Passed,
        (false, true) => TestHistoryClassification::Failed,
    }
}

/// Validates and retains all attempts, then classifies their combined outcome.
pub fn summarize_flaky_test_history(
    test_id: impl Into<String>,
    environment_id: impl Into<String>,
    attempts: Vec<TestAttempt>,
) -> Result<FlakyTestHistory, FlakyHistoryError> {
    let test_id = test_id.into();
    let environment_id = environment_id.into();
    if test_id.trim().is_empty() {
        return Err(FlakyHistoryError::EmptyTestId);
    }
    if environment_id.trim().is_empty() {
        return Err(FlakyHistoryError::EmptyEnvironmentId);
    }
    if attempts.len() > MAX_ATTEMPTS {
        return Err(FlakyHistoryError::TooManyAttempts);
    }
    for (index, attempt) in attempts.iter().enumerate() {
        let expected = index + 1;
        if attempt.attempt != expected {
            return Err(FlakyHistoryError::InvalidAttemptNumber {
                index,
                expected,
                actual: attempt.attempt,
            });
        }
        if DateTime::parse_from_rfc3339(&attempt.started_at).is_err() {
            return Err(FlakyHistoryError::InvalidStartTime { index });
        }
        if !attempt.duration_ms.is_finite() || attempt.duration_ms < 0.0 {
            return Err(FlakyHistoryError::InvalidDuration { index });
        }
        if attempt.outcome == AttemptOutcome::Failed
            && attempt
                .failure_evidence
                .as_deref()
                .is_none_or(|evidence| evidence.trim().is_empty())
        {
            return Err(FlakyHistoryError::MissingFailureEvidence { index });
        }
    }
    let classification = classify(&attempts);
    Ok(FlakyTestHistory {
        test_id,
        environment_id,
        attempts,
        classification,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attempt(number: usize, outcome: AttemptOutcome) -> TestAttempt {
        TestAttempt {
            attempt: number,
            outcome,
            started_at: "2025-01-02T03:04:05Z".into(),
            duration_ms: 250.0,
            failure_evidence: (outcome == AttemptOutcome::Failed)
                .then(|| "assertion failed".into()),
        }
    }

    #[test]
    fn classifies_attempts_and_retains_them() {
        let history = summarize_flaky_test_history(
            "test-a",
            "linux",
            vec![
                attempt(1, AttemptOutcome::Failed),
                attempt(2, AttemptOutcome::Passed),
            ],
        )
        .unwrap();
        assert_eq!(history.classification, TestHistoryClassification::Flaky);
        assert_eq!(history.attempts.len(), 2);
        assert_eq!(
            history.attempts[0].failure_evidence.as_deref(),
            Some("assertion failed")
        );
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![])
                .unwrap()
                .classification,
            TestHistoryClassification::Unknown
        );
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![attempt(1, AttemptOutcome::Passed)])
                .unwrap()
                .classification,
            TestHistoryClassification::Passed
        );
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![attempt(1, AttemptOutcome::Failed)])
                .unwrap()
                .classification,
            TestHistoryClassification::Failed
        );
    }

    #[test]
    fn rejects_invalid_identity_order_time_duration_and_evidence() {
        assert_eq!(
            summarize_flaky_test_history(" ", "e", vec![]).unwrap_err(),
            FlakyHistoryError::EmptyTestId
        );
        assert_eq!(
            summarize_flaky_test_history("t", "", vec![]).unwrap_err(),
            FlakyHistoryError::EmptyEnvironmentId
        );
        assert!(matches!(
            summarize_flaky_test_history("t", "e", vec![attempt(2, AttemptOutcome::Passed)]),
            Err(FlakyHistoryError::InvalidAttemptNumber { .. })
        ));

        let mut invalid = attempt(1, AttemptOutcome::Passed);
        invalid.started_at = "yesterday".into();
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![invalid]).unwrap_err(),
            FlakyHistoryError::InvalidStartTime { index: 0 }
        );

        let mut invalid = attempt(1, AttemptOutcome::Passed);
        invalid.duration_ms = f64::INFINITY;
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![invalid]).unwrap_err(),
            FlakyHistoryError::InvalidDuration { index: 0 }
        );

        let mut invalid = attempt(1, AttemptOutcome::Failed);
        invalid.failure_evidence = Some("  ".into());
        assert_eq!(
            summarize_flaky_test_history("t", "e", vec![invalid]).unwrap_err(),
            FlakyHistoryError::MissingFailureEvidence { index: 0 }
        );
    }

    #[test]
    fn enforces_attempt_limit() {
        let attempts = (1..=101)
            .map(|number| attempt(number, AttemptOutcome::Passed))
            .collect();
        assert_eq!(
            summarize_flaky_test_history("t", "e", attempts).unwrap_err(),
            FlakyHistoryError::TooManyAttempts
        );
    }
}
