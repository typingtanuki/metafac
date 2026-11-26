//! Creates CI follow-up work only for failures bound to the exact current pull-request head.

const MAX_PULL_REQUEST_ID_LENGTH: usize = 200;
const MAX_CHECK_NAME_LENGTH: usize = 200;
const MAX_CHECKS: usize = 500;
const MAX_REASON_LENGTH: usize = 2_000;
const MAX_TITLE_LENGTH: usize = 300;
const MAX_FOLLOW_UP_ID_LENGTH: usize = 300;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CiCheckState {
    Success,
    Failure,
    Pending,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CiOverallState {
    Success,
    Failure,
    Pending,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CiCheck {
    pub name: String,
    pub state: CiCheckState,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CiStatusSnapshot {
    pub state: CiOverallState,
    pub checked_sha: String,
    pub current_head_sha: String,
    pub checks: Vec<CiCheck>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CiFollowUpInput {
    pub pull_request_id: String,
    pub expected_head_sha: String,
    pub checks: CiStatusSnapshot,
    pub title: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CiFollowUpRequest {
    pub pull_request_id: String,
    pub head_sha: String,
    pub failed_checks: Vec<String>,
    pub title: String,
    pub description: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CiFollowUpStatus {
    Created,
    NotNeeded,
    Pending,
    Stale,
    Denied,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CiFollowUpResult {
    pub status: CiFollowUpStatus,
    pub head_sha: String,
    pub failed_checks: Vec<String>,
    pub follow_up_id: Option<String>,
}

/// Host-provided authorization and creation operations. Both are required for actual failures.
pub type AuthorizeFollowUp<'a> = &'a (dyn Fn(&CiFollowUpRequest) -> Result<bool, String> + 'a);
pub type CreateFollowUp<'a> = &'a (dyn Fn(&CiFollowUpRequest) -> Result<String, String> + 'a);

pub struct CiFollowUpRuntime<'a> {
    pub authorize: Option<AuthorizeFollowUp<'a>>,
    pub create_follow_up: Option<CreateFollowUp<'a>>,
}

fn valid_sha(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_snapshot(snapshot: &CiStatusSnapshot) -> Result<(), String> {
    if !valid_sha(&snapshot.checked_sha) || !valid_sha(&snapshot.current_head_sha) {
        return Err("checked and current head SHA must be 40 or 64 hexadecimal characters".into());
    }
    if snapshot.checks.len() > MAX_CHECKS {
        return Err(format!("at most {MAX_CHECKS} checks are allowed"));
    }
    for check in &snapshot.checks {
        let name_length = check.name.chars().count();
        if name_length == 0 || name_length > MAX_CHECK_NAME_LENGTH {
            return Err(format!(
                "check names must contain 1 to {MAX_CHECK_NAME_LENGTH} characters"
            ));
        }
    }
    if snapshot
        .reason
        .as_ref()
        .is_some_and(|reason| reason.chars().count() > MAX_REASON_LENGTH)
    {
        return Err(format!(
            "reason must be at most {MAX_REASON_LENGTH} characters"
        ));
    }
    Ok(())
}

fn result(
    status: CiFollowUpStatus,
    head_sha: &str,
    failed_checks: Vec<String>,
    follow_up_id: Option<String>,
) -> CiFollowUpResult {
    CiFollowUpResult {
        status,
        head_sha: head_sha.to_owned(),
        failed_checks,
        follow_up_id,
    }
}

/// Validates a status snapshot, then separately authorizes and creates requested follow-up work.
pub fn submit_ci_failure_follow_up(
    input: &CiFollowUpInput,
    runtime: &CiFollowUpRuntime<'_>,
) -> Result<CiFollowUpResult, String> {
    let pull_request_id = input.pull_request_id.trim();
    let pull_request_id_length = pull_request_id.chars().count();
    if pull_request_id_length == 0 || pull_request_id_length > MAX_PULL_REQUEST_ID_LENGTH {
        return Err(format!(
            "pull request ID must contain 1 to {MAX_PULL_REQUEST_ID_LENGTH} trimmed characters"
        ));
    }
    if !valid_sha(&input.expected_head_sha) {
        return Err("expected head SHA must be 40 or 64 hexadecimal characters".into());
    }
    validate_snapshot(&input.checks)?;

    let expected_sha = input.expected_head_sha.as_str();
    if input.checks.checked_sha != expected_sha || input.checks.current_head_sha != expected_sha {
        return Ok(result(
            CiFollowUpStatus::Stale,
            expected_sha,
            Vec::new(),
            None,
        ));
    }
    if input.checks.state == CiOverallState::Pending {
        return Ok(result(
            CiFollowUpStatus::Pending,
            expected_sha,
            Vec::new(),
            None,
        ));
    }

    let failed_checks: Vec<String> = input
        .checks
        .checks
        .iter()
        .filter(|check| check.state == CiCheckState::Failure)
        .map(|check| check.name.clone())
        .collect();
    if input.checks.state != CiOverallState::Failure || failed_checks.is_empty() {
        return Ok(result(
            CiFollowUpStatus::NotNeeded,
            expected_sha,
            Vec::new(),
            None,
        ));
    }

    let title = input.title.trim();
    let title_length = title.chars().count();
    if title_length == 0 || title_length > MAX_TITLE_LENGTH {
        return Err(format!(
            "title must contain 1 to {MAX_TITLE_LENGTH} trimmed characters"
        ));
    }
    let request = CiFollowUpRequest {
        pull_request_id: pull_request_id.to_owned(),
        head_sha: expected_sha.to_owned(),
        description: format!(
            "CI failed for pull request {pull_request_id} at {expected_sha}: {}",
            failed_checks.join(", ")
        ),
        failed_checks,
        title: title.to_owned(),
    };
    let authorize = runtime
        .authorize
        .ok_or_else(|| "CI follow-up requires a separate authorization callback".to_owned())?;
    let create_follow_up = runtime
        .create_follow_up
        .ok_or_else(|| "CI follow-up requires a separate creation callback".to_owned())?;

    if !authorize(&request)? {
        return Ok(result(
            CiFollowUpStatus::Denied,
            expected_sha,
            request.failed_checks,
            None,
        ));
    }
    let follow_up_id = create_follow_up(&request)?;
    let follow_up_id = follow_up_id.trim();
    let follow_up_id_length = follow_up_id.chars().count();
    if follow_up_id_length == 0 || follow_up_id_length > MAX_FOLLOW_UP_ID_LENGTH {
        return Err(format!(
            "follow-up ID must contain 1 to {MAX_FOLLOW_UP_ID_LENGTH} trimmed characters"
        ));
    }
    Ok(result(
        CiFollowUpStatus::Created,
        expected_sha,
        request.failed_checks,
        Some(follow_up_id.to_owned()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn input(state: CiOverallState) -> CiFollowUpInput {
        CiFollowUpInput {
            pull_request_id: " 42 ".into(),
            expected_head_sha: SHA.into(),
            checks: CiStatusSnapshot {
                state,
                checked_sha: SHA.into(),
                current_head_sha: SHA.into(),
                checks: vec![CiCheck {
                    name: "unit-tests".into(),
                    state: if state == CiOverallState::Failure {
                        CiCheckState::Failure
                    } else if state == CiOverallState::Pending {
                        CiCheckState::Pending
                    } else {
                        CiCheckState::Success
                    },
                }],
                reason: None,
            },
            title: "  Repair CI failure  ".into(),
        }
    }

    #[test]
    fn stale_pending_and_passing_results_do_not_call_host() {
        let calls = Cell::new(0);
        let callback = |_: &CiFollowUpRequest| {
            calls.set(calls.get() + 1);
            Ok(true)
        };
        let runtime = CiFollowUpRuntime {
            authorize: Some(&callback),
            create_follow_up: None,
        };

        let mut stale = input(CiOverallState::Failure);
        stale.checks.current_head_sha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into();
        let stale_result = submit_ci_failure_follow_up(&stale, &runtime).unwrap();
        assert_eq!(stale_result.status, CiFollowUpStatus::Stale);
        assert_eq!(stale_result.head_sha, SHA);
        assert!(stale_result.failed_checks.is_empty());

        assert_eq!(
            submit_ci_failure_follow_up(&input(CiOverallState::Pending), &runtime)
                .unwrap()
                .status,
            CiFollowUpStatus::Pending
        );
        assert_eq!(
            submit_ci_failure_follow_up(&input(CiOverallState::Success), &runtime)
                .unwrap()
                .status,
            CiFollowUpStatus::NotNeeded
        );
        let mut no_failed_checks = input(CiOverallState::Failure);
        no_failed_checks.checks.checks[0].state = CiCheckState::Success;
        assert_eq!(
            submit_ci_failure_follow_up(&no_failed_checks, &runtime)
                .unwrap()
                .status,
            CiFollowUpStatus::NotNeeded
        );
        assert_eq!(calls.get(), 0);
    }

    #[test]
    fn authorizes_exact_request_and_creates_validated_id() {
        let expected = CiFollowUpRequest {
            pull_request_id: "42".into(),
            head_sha: SHA.into(),
            failed_checks: vec!["unit-tests".into()],
            title: "Repair CI failure".into(),
            description: format!("CI failed for pull request 42 at {SHA}: unit-tests"),
        };
        let authorize = |request: &CiFollowUpRequest| {
            assert_eq!(request, &expected);
            Ok(true)
        };
        let create = |request: &CiFollowUpRequest| {
            assert_eq!(request, &expected);
            Ok(" task-9 ".into())
        };
        let runtime = CiFollowUpRuntime {
            authorize: Some(&authorize),
            create_follow_up: Some(&create),
        };
        let result =
            submit_ci_failure_follow_up(&input(CiOverallState::Failure), &runtime).unwrap();
        assert_eq!(result.status, CiFollowUpStatus::Created);
        assert_eq!(result.follow_up_id.as_deref(), Some("task-9"));
        assert_eq!(result.failed_checks, vec!["unit-tests"]);
    }

    #[test]
    fn denial_never_creates_follow_up() {
        let create_calls = Cell::new(0);
        let authorize = |_: &CiFollowUpRequest| Ok(false);
        let create = |_: &CiFollowUpRequest| {
            create_calls.set(create_calls.get() + 1);
            Ok("unexpected".into())
        };
        let runtime = CiFollowUpRuntime {
            authorize: Some(&authorize),
            create_follow_up: Some(&create),
        };
        let result =
            submit_ci_failure_follow_up(&input(CiOverallState::Failure), &runtime).unwrap();
        assert_eq!(result.status, CiFollowUpStatus::Denied);
        assert_eq!(result.failed_checks, vec!["unit-tests"]);
        assert_eq!(create_calls.get(), 0);
    }

    #[test]
    fn rejects_invalid_inputs_and_missing_callbacks() {
        let missing = CiFollowUpRuntime {
            authorize: None,
            create_follow_up: None,
        };
        assert!(submit_ci_failure_follow_up(&input(CiOverallState::Failure), &missing).is_err());

        let authorize = |_: &CiFollowUpRequest| Ok(true);
        let only_authorize = CiFollowUpRuntime {
            authorize: Some(&authorize),
            create_follow_up: None,
        };
        assert!(
            submit_ci_failure_follow_up(&input(CiOverallState::Failure), &only_authorize).is_err()
        );

        let mut invalid_sha = input(CiOverallState::Success);
        invalid_sha.expected_head_sha = "not-a-sha".into();
        assert!(submit_ci_failure_follow_up(&invalid_sha, &missing).is_err());

        let mut invalid_check = input(CiOverallState::Failure);
        invalid_check.checks.checks[0].name.clear();
        assert!(submit_ci_failure_follow_up(&invalid_check, &missing).is_err());

        let mut invalid_title = input(CiOverallState::Failure);
        invalid_title.title = "   ".into();
        let invalid_title_runtime = CiFollowUpRuntime {
            authorize: Some(&authorize),
            create_follow_up: Some(&authorize_id),
        };
        assert!(submit_ci_failure_follow_up(&invalid_title, &invalid_title_runtime).is_err());

        fn authorize_id(_: &CiFollowUpRequest) -> Result<String, String> {
            Ok("id".into())
        }
    }
}
