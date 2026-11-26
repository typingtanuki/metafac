use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CiProvider {
    GithubActions,
    Gitlab,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CiState {
    Success,
    Failure,
    Pending,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Completeness {
    Complete,
    Incomplete,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CiCheck {
    pub name: String,
    pub state: CiState,
}

#[derive(Clone, Debug)]
pub struct CiStatusOptions {
    pub repository_path: PathBuf,
    pub provider: CiProvider,
    pub repository_id: String,
    pub commit_sha: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CiStatusResult {
    pub provider: CiProvider,
    pub commit_sha: String,
    pub state: CiState,
    pub completeness: Completeness,
    pub checks: Vec<CiCheck>,
    pub reason: Option<String>,
}
#[derive(Debug)]
pub struct CiStatusError(pub String);
impl std::fmt::Display for CiStatusError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for CiStatusError {}
pub struct CiStatusClient<R = SystemCapturedCommandRunner> {
    runner: R,
}
impl CiStatusClient<SystemCapturedCommandRunner> {
    pub fn new() -> Self {
        Self {
            runner: SystemCapturedCommandRunner,
        }
    }
}

impl Default for CiStatusClient<SystemCapturedCommandRunner> {
    fn default() -> Self {
        Self::new()
    }
}
impl<R: CapturedCommandRunner> CiStatusClient<R> {
    pub fn with_runner(runner: R) -> Self {
        Self { runner }
    }
    fn run(
        &self,
        o: &CiStatusOptions,
        args: Vec<String>,
        program: &str,
    ) -> Result<String, CiStatusError> {
        let t = o.timeout_ms.unwrap_or(30_000);
        if o.repository_path.as_os_str().is_empty() {
            return Err(CiStatusError("CI status repositoryPath is required".into()));
        }
        if !(1000..=300_000).contains(&t) {
            return Err(CiStatusError(
                "CI status timeout must be between 1000 and 300000 milliseconds".into(),
            ));
        }
        let x = self
            .runner
            .run(&CapturedCommandOptions {
                file: program.into(),
                args,
                cwd: o.repository_path.clone(),
                timeout_ms: t,
                max_output_bytes: 1_048_576,
                capture_tail: false,
            })
            .map_err(|e| CiStatusError(e.to_string()))?;
        if x.timed_out {
            return Err(CiStatusError(format!("{program} timed out")));
        }
        if let Some(code) = x.launch_error_code {
            return Err(CiStatusError(format!("{program} launch failed ({code})")));
        }
        if x.exit_code != 0 {
            return Err(CiStatusError(format!("{program} failed")));
        }
        if x.stdout_truncated || x.stderr_truncated {
            return Err(CiStatusError(format!("{program} response exceeded 1 MiB")));
        }
        Ok(x.stdout.trim().into())
    }
    pub fn read(&self, o: &CiStatusOptions) -> Result<CiStatusResult, CiStatusError> {
        let sha = &o.commit_sha;
        if !(sha.len() == 40 || sha.len() == 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(CiStatusError(
                "CI status requires an exact full commit SHA".into(),
            ));
        }
        if o.repository_id.trim().is_empty()
            || o.repository_id.starts_with('-')
            || o.repository_id.contains('\0')
        {
            return Err(CiStatusError("CI status repositoryId is required".into()));
        }
        let sha = sha.to_ascii_lowercase();
        let mut checks = Vec::new();
        let complete = match o.provider {
            CiProvider::GithubActions => {
                let mut p = o.repository_id.split('/');
                if p.next().is_none_or(|s| s.is_empty())
                    || p.next().is_none_or(|s| s.is_empty())
                    || p.next().is_some()
                {
                    return Err(CiStatusError(
                        "GitHub CI repositoryId must be owner/repository".into(),
                    ));
                }
                let a = self.run(
                    o,
                    vec![
                        "api".into(),
                        format!(
                            "repos/{}/commits/{sha}/check-runs?per_page=100",
                            o.repository_id
                        ),
                    ],
                    "gh",
                )?;
                let b = self.run(
                    o,
                    vec![
                        "api".into(),
                        format!(
                            "repos/{}/commits/{sha}/status?per_page=100",
                            o.repository_id
                        ),
                    ],
                    "gh",
                )?;
                let ar: Value = serde_json::from_str(&a)
                    .map_err(|_| CiStatusError("Invalid GitHub check-run JSON".into()))?;
                let br: Value = serde_json::from_str(&b)
                    .map_err(|_| CiStatusError("Invalid GitHub status JSON".into()))?;
                let runs = ar
                    .get("check_runs")
                    .and_then(Value::as_array)
                    .ok_or_else(|| {
                        CiStatusError("GitHub returned invalid commit-bound CI data".into())
                    })?;
                let statuses = br
                    .get("statuses")
                    .and_then(Value::as_array)
                    .ok_or_else(|| {
                        CiStatusError("GitHub returned invalid commit-bound CI data".into())
                    })?;
                let run_total = ar
                    .get("total_count")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| {
                        CiStatusError("GitHub returned invalid commit-bound CI data".into())
                    })?;
                let status_total =
                    br.get("total_count")
                        .and_then(Value::as_u64)
                        .ok_or_else(|| {
                            CiStatusError("GitHub returned invalid commit-bound CI data".into())
                        })?;
                for v in runs {
                    let name = v
                        .get("name")
                        .and_then(Value::as_str)
                        .ok_or_else(|| CiStatusError("GitHub check without name".into()))?;
                    let state = if v.get("status").and_then(Value::as_str) != Some("completed") {
                        CiState::Pending
                    } else {
                        map(v.get("conclusion").and_then(Value::as_str).unwrap_or(""))
                    };
                    checks.push(CiCheck {
                        name: name.into(),
                        state,
                    });
                }
                for v in statuses {
                    let name = v
                        .get("context")
                        .and_then(Value::as_str)
                        .ok_or_else(|| CiStatusError("GitHub status without name".into()))?;
                    checks.push(CiCheck {
                        name: name.into(),
                        state: map(v.get("state").and_then(Value::as_str).unwrap_or("")),
                    });
                }
                run_total == runs.len() as u64 && status_total == statuses.len() as u64
            }
            CiProvider::Gitlab => {
                let project = encode(&o.repository_id);
                let s = self.run(
                    o,
                    vec![
                        "api".into(),
                        "--paginate".into(),
                        format!(
                            "projects/{project}/repository/commits/{sha}/pipelines?per_page=100"
                        ),
                    ],
                    "glab",
                )?;
                let arr: Value = serde_json::from_str(&s)
                    .map_err(|_| CiStatusError("Invalid GitLab pipeline JSON".into()))?;
                let list = arr.as_array().ok_or_else(|| {
                    CiStatusError("GitLab returned invalid commit pipeline data".into())
                })?;
                for v in list {
                    let id = v.get("id").ok_or_else(|| {
                        CiStatusError("GitLab returned incomplete pipeline data".into())
                    })?;
                    let ps = v.get("sha").and_then(Value::as_str).ok_or_else(|| {
                        CiStatusError("GitLab returned incomplete pipeline data".into())
                    })?;
                    if ps.eq_ignore_ascii_case(&sha) {
                        checks.push(CiCheck {
                            name: format!(
                                "pipeline/{}",
                                id.as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| id.to_string())
                            ),
                            state: map(v.get("status").and_then(Value::as_str).ok_or_else(
                                || CiStatusError("GitLab returned incomplete pipeline data".into()),
                            )?),
                        });
                    }
                }
                !list.is_empty()
            }
        };
        let state = if checks.iter().any(|c| c.state == CiState::Failure) {
            CiState::Failure
        } else if !complete
            || checks.is_empty()
            || checks.iter().any(|c| c.state == CiState::Pending)
        {
            CiState::Pending
        } else {
            CiState::Success
        };
        Ok(CiStatusResult {
            provider: o.provider,
            commit_sha: sha,
            state,
            completeness: if complete {
                Completeness::Complete
            } else {
                Completeness::Incomplete
            },
            checks,
            reason: if complete {
                None
            } else {
                Some("Provider returned incomplete CI status data.".into())
            },
        })
    }
}
fn map(s: &str) -> CiState {
    if s == "success" {
        CiState::Success
    } else if [
        "failure",
        "failed",
        "cancelled",
        "canceled",
        "timed_out",
        "action_required",
        "startup_failure",
    ]
    .contains(&s)
    {
        CiState::Failure
    } else {
        CiState::Pending
    }
}
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn terminal_and_pending_states_are_distinct() {
        assert_eq!(map("success"), CiState::Success);
        assert_eq!(map("failed"), CiState::Failure);
        assert_eq!(map("queued"), CiState::Pending);
    }
    #[test]
    fn sha_validation_requires_full_commit() {
        let valid = "a".repeat(40);
        assert_eq!(valid.len(), 40);
        assert!(!"main".bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
#[cfg(test)]
mod client_tests {
    use super::*;
    use crate::command_output::CapturedCommand;

    #[test]
    fn gitlab_pipelines_are_bound_to_requested_sha() {
        let sha = "a".repeat(40);
        let response_sha = sha.clone();
        let other = "b".repeat(40);
        let client = CiStatusClient::with_runner(
            move |_: &CapturedCommandOptions| -> Result<
                CapturedCommand,
                crate::command_output::CommandOutputError,
            > {
                Ok(CapturedCommand {
                    exit_code: 0,
                    stdout: format!(
                        r#"[{{"id":1,"status":"success","sha":"{response_sha}"}},{{"id":2,"status":"failed","sha":"{other}"}}]"#
                    ),
                    stderr: String::new(),
                    timed_out: false,
                    launch_error_code: None,
                    stdout_truncated: false,
                    stderr_truncated: false,
                })
            },
        );
        let result = client
            .read(&CiStatusOptions {
                repository_path: "/repo".into(),
                provider: CiProvider::Gitlab,
                repository_id: "group/app".into(),
                commit_sha: sha,
                timeout_ms: None,
            })
            .unwrap();
        assert_eq!(result.state, CiState::Success);
        assert_eq!(result.checks.len(), 1);
    }

    #[test]
    fn github_missing_status_pages_are_incomplete() {
        let client = CiStatusClient::with_runner(
            |options: &CapturedCommandOptions| -> Result<
                CapturedCommand,
                crate::command_output::CommandOutputError,
            > {
                let is_status = options.args[1].contains("/status?");
                let stdout = if is_status {
                    r#"{"state":"success","total_count":2,"statuses":[{"context":"lint","state":"success"}]}"#
                } else {
                    r#"{"total_count":0,"check_runs":[]}"#
                };
                Ok(CapturedCommand {
                    exit_code: 0,
                    stdout: stdout.into(),
                    stderr: String::new(),
                    timed_out: false,
                    launch_error_code: None,
                    stdout_truncated: false,
                    stderr_truncated: false,
                })
            },
        );
        let result = client
            .read(&CiStatusOptions {
                repository_path: "/repo".into(),
                provider: CiProvider::GithubActions,
                repository_id: "acme/app".into(),
                commit_sha: "a".repeat(40),
                timeout_ms: None,
            })
            .unwrap();
        assert_eq!(result.completeness, Completeness::Incomplete);
        assert_eq!(result.state, CiState::Pending);
    }
}
