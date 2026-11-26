use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use std::path::PathBuf;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PullRequestProvider {
    Github,
    Gitlab,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckState {
    Success,
    Failure,
    Pending,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullRequest {
    pub id: String,
    pub title: String,
    pub state: String,
    pub url: String,
    pub head_sha: Option<String>,
    pub base_repository: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Check {
    pub name: String,
    pub state: CheckState,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullRequestCheckStatus {
    pub state: CheckState,
    pub checked_sha: String,
    pub current_head_sha: String,
    pub checks: Vec<Check>,
    pub reason: Option<String>,
}
#[derive(Clone, Debug)]
pub struct PullRequestOptions {
    pub repository_path: PathBuf,
    pub provider: Option<PullRequestProvider>,
    pub repository_id: Option<String>,
    pub pull_request_id: Option<String>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub base: Option<String>,
    pub head: Option<String>,
    pub merge_method: Option<String>,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MutationOperation {
    Create,
    Merge,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MutationOutcome {
    Failed,
    Unknown,
}
#[derive(Debug)]
pub struct PullRequestMutationError {
    pub operation: MutationOperation,
    pub outcome: MutationOutcome,
    pub message: String,
    pub resource_reference: Option<String>,
}
impl std::fmt::Display for PullRequestMutationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for PullRequestMutationError {}
#[derive(Debug)]
pub struct PullRequestError(pub String);
impl std::fmt::Display for PullRequestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for PullRequestError {}
pub struct PullRequestClient<R = SystemCapturedCommandRunner> {
    runner: R,
}
impl PullRequestClient<SystemCapturedCommandRunner> {
    pub fn new() -> Self {
        Self::default()
    }
}
impl Default for PullRequestClient<SystemCapturedCommandRunner> {
    fn default() -> Self {
        Self {
            runner: SystemCapturedCommandRunner,
        }
    }
}
impl<R: CapturedCommandRunner> PullRequestClient<R> {
    pub fn with_runner(runner: R) -> Self {
        Self { runner }
    }
    fn run(
        &self,
        o: &PullRequestOptions,
        provider: PullRequestProvider,
        args: Vec<String>,
    ) -> Result<String, PullRequestError> {
        let t = o.timeout_ms.unwrap_or(30_000);
        if o.repository_path.as_os_str().is_empty() {
            return Err(PullRequestError("Repository path is required".into()));
        }
        if !(1000..=300_000).contains(&t) {
            return Err(PullRequestError(
                "Pull request timeout must be between 1000 and 300000 milliseconds".into(),
            ));
        }
        let file = if provider == PullRequestProvider::Github {
            "gh"
        } else {
            "glab"
        };
        let x = self
            .runner
            .run(&CapturedCommandOptions {
                file: file.into(),
                args,
                cwd: o.repository_path.clone(),
                timeout_ms: t,
                max_output_bytes: 1_048_576,
                capture_tail: false,
            })
            .map_err(|e| PullRequestError(e.to_string()))?;
        if x.timed_out {
            return Err(PullRequestError(format!("{file} timed out")));
        }
        if let Some(code) = x.launch_error_code {
            return Err(PullRequestError(format!("{file} launch failed ({code})")));
        }
        if x.exit_code != 0 {
            return Err(PullRequestError(format!("{file} failed")));
        }
        if x.stdout_truncated || x.stderr_truncated {
            return Err(PullRequestError(format!("{file} response exceeded 1 MiB")));
        }
        Ok(x.stdout.trim().into())
    }
    pub fn checks(
        &self,
        o: &PullRequestOptions,
    ) -> Result<PullRequestCheckStatus, PullRequestError> {
        let p = self.provider(o)?;
        if p == PullRequestProvider::Gitlab {
            let id = req(o.pull_request_id.as_deref(), "Pull request ID")?;
            let repo = gitlab_repo(o)?;
            let first = self.read(o)?;
            let sha = req(first.head_sha.as_deref(), "GitLab merge request head SHA")?
                .to_ascii_lowercase();
            let raw = self.run(
                o,
                p,
                vec![
                    "api".into(),
                    "--paginate".into(),
                    format!(
                        "projects/{repo}/merge_requests/{}/pipelines?per_page=100",
                        encode(id)
                    ),
                ],
            )?;
            let pipes: Value = serde_json::from_str(&raw)
                .map_err(|_| PullRequestError("Invalid GitLab pipeline data".into()))?;
            let list = pipes
                .as_array()
                .ok_or_else(|| PullRequestError("Invalid GitLab pipeline data".into()))?;
            let mut checks = Vec::new();
            for v in list {
                let ps = v
                    .get("sha")
                    .and_then(Value::as_str)
                    .ok_or_else(|| PullRequestError("Incomplete GitLab pipeline data".into()))?;
                if ps.eq_ignore_ascii_case(&sha) {
                    checks.push(Check {
                        name: format!(
                            "pipeline/{}",
                            v.get("id")
                                .ok_or_else(|| PullRequestError("Missing pipeline ID".into()))?
                        ),
                        state: map_gitlab_pipeline(
                            v.get("status").and_then(Value::as_str).ok_or_else(|| {
                                PullRequestError("Missing pipeline status".into())
                            })?,
                        ),
                    })
                }
            }
            let current = self
                .read(o)?
                .head_sha
                .unwrap_or_default()
                .to_ascii_lowercase();
            let state = if current != sha || checks.is_empty() {
                CheckState::Pending
            } else if checks.iter().any(|c| c.state == CheckState::Failure) {
                CheckState::Failure
            } else if checks.iter().any(|c| c.state == CheckState::Pending) {
                CheckState::Pending
            } else {
                CheckState::Success
            };
            return Ok(PullRequestCheckStatus {
                state,
                checked_sha: sha.clone(),
                current_head_sha: current.clone(),
                checks,
                reason: if current != sha {
                    Some(
                        "GitLab merge request head changed while pipelines were being read.".into(),
                    )
                } else {
                    None
                },
            });
        }
        let pr = self.read(o)?;
        let sha = req(pr.head_sha.as_deref(), "Pull request head SHA")?.to_ascii_lowercase();
        let repo = req(
            pr.base_repository.as_deref(),
            "Pull request base repository",
        )?;
        let prefix = format!("repos/{repo}/commits/{sha}");
        let a = self.run(
            o,
            p,
            vec!["api".into(), format!("{prefix}/check-runs?per_page=100")],
        )?;
        let b = self.run(
            o,
            p,
            vec!["api".into(), format!("{prefix}/status?per_page=100")],
        )?;
        let ar: Value = serde_json::from_str(&a)
            .map_err(|_| PullRequestError("Invalid check-run data".into()))?;
        let br: Value = serde_json::from_str(&b)
            .map_err(|_| PullRequestError("Invalid commit-status data".into()))?;
        let runs = ar
            .get("check_runs")
            .and_then(Value::as_array)
            .ok_or_else(|| PullRequestError("Invalid check-run data".into()))?;
        let statuses = br
            .get("statuses")
            .and_then(Value::as_array)
            .ok_or_else(|| PullRequestError("Invalid commit-status data".into()))?;
        let mut checks = Vec::new();
        for v in runs {
            checks.push(Check {
                name: v
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or_else(|| PullRequestError("Missing check name".into()))?
                    .into(),
                state: if v.get("status").and_then(Value::as_str) != Some("completed") {
                    CheckState::Pending
                } else if v.get("conclusion").and_then(Value::as_str) == Some("success") {
                    CheckState::Success
                } else {
                    CheckState::Failure
                },
            })
        }
        for v in statuses {
            checks.push(Check {
                name: v
                    .get("context")
                    .and_then(Value::as_str)
                    .ok_or_else(|| PullRequestError("Missing status context".into()))?
                    .into(),
                state: map(v.get("state").and_then(Value::as_str).unwrap_or("")),
            })
        }
        let current = self
            .read(o)?
            .head_sha
            .unwrap_or_default()
            .to_ascii_lowercase();
        let complete = ar.get("total_count").and_then(Value::as_u64) == Some(runs.len() as u64)
            && br.get("total_count").and_then(Value::as_u64) == Some(statuses.len() as u64);
        let commit_status_failed = br.get("state").and_then(Value::as_str) == Some("failure");
        let state = if current != sha {
            CheckState::Pending
        } else if commit_status_failed || checks.iter().any(|c| c.state == CheckState::Failure) {
            CheckState::Failure
        } else if checks.is_empty()
            || !complete
            || checks.iter().any(|c| c.state == CheckState::Pending)
        {
            CheckState::Pending
        } else {
            CheckState::Success
        };
        Ok(PullRequestCheckStatus {
            state,
            checked_sha: sha.clone(),
            current_head_sha: current.clone(),
            checks,
            reason: if current != sha {
                Some("Pull request head changed while checks were being read.".into())
            } else if !complete {
                Some("GitHub returned an incomplete check list; merge remains blocked.".into())
            } else {
                None
            },
        })
    }
    pub fn read(&self, o: &PullRequestOptions) -> Result<PullRequest, PullRequestError> {
        let p = self.provider(o)?;
        let id = req(o.pull_request_id.as_deref(), "Pull request ID")?;
        if p == PullRequestProvider::Github {
            let s = self.run(
                o,
                p,
                vec![
                    "pr".into(),
                    "view".into(),
                    id.into(),
                    "--json".into(),
                    "number,title,state,url,headRefOid,baseRepository".into(),
                ],
            )?;
            parse_github(&s)
        } else {
            let repo = gitlab_repo(o)?;
            let s = self.run(
                o,
                p,
                vec![
                    "api".into(),
                    format!("projects/{repo}/merge_requests/{}", encode(id)),
                ],
            )?;
            parse_gitlab(&s, req(o.repository_id.as_deref(), "GitLab repositoryId")?)
        }
    }
    pub fn create(&self, o: &PullRequestOptions) -> Result<PullRequest, PullRequestMutationError> {
        let p = self.provider(o).map_err(|e| {
            mutation(
                MutationOperation::Create,
                MutationOutcome::Failed,
                e.0,
                None,
            )
        })?;
        if p == PullRequestProvider::Gitlab {
            return Err(mutation(
                MutationOperation::Create,
                MutationOutcome::Failed,
                "GitLab pull request creation is unsupported".into(),
                None,
            ));
        }
        let title = req(o.title.as_deref(), "Pull request title").map_err(|e| {
            mutation(
                MutationOperation::Create,
                MutationOutcome::Failed,
                e.0,
                None,
            )
        })?;
        let mut args = vec![
            "pr".into(),
            "create".into(),
            "--title".into(),
            title.into(),
            "--body".into(),
            o.body.clone().unwrap_or_default(),
        ];
        for (flag, value) in [("--base", o.base.as_deref()), ("--head", o.head.as_deref())] {
            if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
                let value = value.trim();
                if value.contains('\0') {
                    return Err(mutation(
                        MutationOperation::Create,
                        MutationOutcome::Failed,
                        format!("Invalid {flag} branch"),
                        None,
                    ));
                }
                args.extend([flag.into(), value.into()]);
            }
        }
        let url = self.run(o, p, args).map_err(|e| {
            let result = if definite_launch_failure(&e) {
                MutationOutcome::Failed
            } else {
                MutationOutcome::Unknown
            };
            mutation(MutationOperation::Create, result, e.0, None)
        })?;
        if !valid_pull_request_url(&url) {
            return Err(mutation(
                MutationOperation::Create,
                MutationOutcome::Unknown,
                "GitHub CLI did not return a valid PR URL".into(),
                None,
            ));
        }
        let raw = self
            .run(
                o,
                p,
                vec![
                    "pr".into(),
                    "view".into(),
                    url.clone(),
                    "--json".into(),
                    "number,title,state,url,headRefOid,baseRepository".into(),
                ],
            )
            .map_err(|e| {
                mutation(
                    MutationOperation::Create,
                    MutationOutcome::Unknown,
                    e.0,
                    Some(url.clone()),
                )
            })?;
        parse_github(&raw).map_err(|e| {
            mutation(
                MutationOperation::Create,
                MutationOutcome::Unknown,
                e.0,
                Some(url),
            )
        })
    }
    pub fn merge(&self, o: &PullRequestOptions) -> Result<PullRequest, PullRequestMutationError> {
        let p = self
            .provider(o)
            .map_err(|e| mutation(MutationOperation::Merge, MutationOutcome::Failed, e.0, None))?;
        if p == PullRequestProvider::Gitlab {
            return Err(mutation(
                MutationOperation::Merge,
                MutationOutcome::Failed,
                "GitLab merge is unsupported".into(),
                None,
            ));
        }
        let id = req(o.pull_request_id.as_deref(), "Pull request ID")
            .map_err(|e| mutation(MutationOperation::Merge, MutationOutcome::Failed, e.0, None))?
            .to_owned();
        let before = self.read(o).map_err(|e| {
            mutation(
                MutationOperation::Merge,
                MutationOutcome::Failed,
                e.0,
                Some(id.clone()),
            )
        })?;
        if before.state.eq_ignore_ascii_case("MERGED") {
            return Ok(before);
        }
        let method = o.merge_method.as_deref().unwrap_or("squash");
        if !["merge", "squash", "rebase"].contains(&method) {
            return Err(mutation(
                MutationOperation::Merge,
                MutationOutcome::Failed,
                "Invalid pull request merge method".into(),
                Some(id),
            ));
        }
        let checks = self
            .checks(o)
            .map_err(|e| mutation(MutationOperation::Merge, MutationOutcome::Failed, e.0, None))?;
        if checks.state != CheckState::Success || checks.checked_sha != checks.current_head_sha {
            return Err(mutation(
                MutationOperation::Merge,
                MutationOutcome::Failed,
                "Checks are not successful for current head".into(),
                None,
            ));
        }
        let result = self
            .run(
                o,
                p,
                vec![
                    "pr".into(),
                    "merge".into(),
                    id.clone(),
                    format!("--{method}"),
                    "--match-head-commit".into(),
                    checks.checked_sha,
                ],
            )
            .err();
        if let Some(error) = result {
            if let Ok(recovered) = self.read(o) {
                if recovered.state.eq_ignore_ascii_case("MERGED") {
                    return Ok(recovered);
                }
            }
            let outcome = if error.0.contains("launch failed") {
                MutationOutcome::Failed
            } else {
                MutationOutcome::Unknown
            };
            return Err(mutation(
                MutationOperation::Merge,
                outcome,
                error.0,
                Some(id),
            ));
        }
        let recovered = self.read(o).map_err(|e| {
            mutation(
                MutationOperation::Merge,
                MutationOutcome::Unknown,
                e.0,
                Some(id.clone()),
            )
        })?;
        if !recovered.state.eq_ignore_ascii_case("MERGED") {
            return Err(mutation(
                MutationOperation::Merge,
                MutationOutcome::Unknown,
                "Merge command completed but GitHub did not confirm merged state".into(),
                Some(id),
            ));
        }
        Ok(recovered)
    }
    fn provider(&self, o: &PullRequestOptions) -> Result<PullRequestProvider, PullRequestError> {
        if let Some(p) = o.provider {
            return Ok(p);
        }
        let path = o.repository_path.join(".software-factory.json");
        match std::fs::read_to_string(path) {
            Ok(text) => {
                let value: Value = serde_json::from_str(&text)
                    .map_err(|_| PullRequestError("Invalid repository configuration".into()))?;
                match value
                    .pointer("/pullRequest/provider")
                    .and_then(Value::as_str)
                {
                    Some("github") => Ok(PullRequestProvider::Github),
                    Some("gitlab") => Ok(PullRequestProvider::Gitlab),
                    Some(_) => Err(PullRequestError(
                        "Unknown pull request provider in .software-factory.json".into(),
                    )),
                    None => Ok(PullRequestProvider::Github),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PullRequestProvider::Github),
            Err(e) => Err(PullRequestError(e.to_string())),
        }
    }
}
#[derive(Debug)]
pub enum PullRequestOperationResult {
    PullRequest(PullRequest),
    Checks(PullRequestCheckStatus),
}

#[derive(Debug)]
pub enum PullRequestOperationError {
    Request(PullRequestError),
    Mutation(PullRequestMutationError),
    UnknownOperation(String),
}

impl std::fmt::Display for PullRequestOperationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Request(error) => std::fmt::Display::fmt(error, formatter),
            Self::Mutation(error) => std::fmt::Display::fmt(error, formatter),
            Self::UnknownOperation(operation) => {
                write!(formatter, "Unknown pull request operation: {operation}")
            }
        }
    }
}

impl std::error::Error for PullRequestOperationError {}

pub fn run_pull_request_operation<R: CapturedCommandRunner>(
    client: &PullRequestClient<R>,
    operation: &str,
    options: &PullRequestOptions,
) -> Result<PullRequestOperationResult, PullRequestOperationError> {
    match operation {
        "create" => client
            .create(options)
            .map(PullRequestOperationResult::PullRequest)
            .map_err(PullRequestOperationError::Mutation),
        "read" => client
            .read(options)
            .map(PullRequestOperationResult::PullRequest)
            .map_err(PullRequestOperationError::Request),
        "checks" => client
            .checks(options)
            .map(PullRequestOperationResult::Checks)
            .map_err(PullRequestOperationError::Request),
        "merge" => client
            .merge(options)
            .map(PullRequestOperationResult::PullRequest)
            .map_err(PullRequestOperationError::Mutation),
        operation => Err(PullRequestOperationError::UnknownOperation(
            operation.to_owned(),
        )),
    }
}

fn mutation(
    op: MutationOperation,
    outcome: MutationOutcome,
    message: String,
    resource_reference: Option<String>,
) -> PullRequestMutationError {
    PullRequestMutationError {
        operation: op,
        outcome,
        message,
        resource_reference,
    }
}
fn req<'a>(s: Option<&'a str>, label: &str) -> Result<&'a str, PullRequestError> {
    s.map(str::trim)
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| PullRequestError(format!("{label} is required")))
}
fn scalar_id(value: Option<&Value>, label: &str) -> Result<String, PullRequestError> {
    match value {
        Some(Value::Number(number)) => number
            .as_u64()
            .filter(|number| *number > 0 && *number <= 9_007_199_254_740_991)
            .map(|number| number.to_string())
            .ok_or_else(|| PullRequestError(format!("Invalid {label}"))),
        Some(Value::String(value))
            if !value.trim().is_empty() && !value.contains('\0') && value.len() <= 255 =>
        {
            Ok(value.to_owned())
        }
        _ => Err(PullRequestError(format!("Invalid {label}"))),
    }
}

fn parse_github(s: &str) -> Result<PullRequest, PullRequestError> {
    let v: Value =
        serde_json::from_str(s).map_err(|_| PullRequestError("Invalid GitHub PR JSON".into()))?;
    let id = scalar_id(v.get("number"), "PR number")?;
    let head = v
        .get("headRefOid")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if head.as_deref().is_some_and(|x| !is_sha(x)) {
        return Err(PullRequestError("Invalid pull request head SHA".into()));
    }
    let base = v
        .pointer("/baseRepository/nameWithOwner")
        .and_then(Value::as_str)
        .filter(|s| valid_repo(s))
        .map(str::to_owned);
    Ok(PullRequest {
        id,
        title: strf(&v, "title")?,
        state: strf(&v, "state")?,
        url: strf(&v, "url")?,
        head_sha: head,
        base_repository: base,
    })
}
fn parse_gitlab(s: &str, repo: &str) -> Result<PullRequest, PullRequestError> {
    let v: Value =
        serde_json::from_str(s).map_err(|_| PullRequestError("Invalid GitLab MR JSON".into()))?;
    let head = v.get("sha").and_then(Value::as_str).map(str::to_owned);
    if head.as_deref().is_some_and(|s| !is_sha(s)) {
        return Err(PullRequestError("Invalid merge request head SHA".into()));
    }
    Ok(PullRequest {
        id: scalar_id(v.get("iid"), "IID")?,
        title: strf(&v, "title")?,
        state: strf(&v, "state")?,
        url: strf(&v, "web_url")?,
        head_sha: head,
        base_repository: Some(repo.into()),
    })
}
fn strf(v: &Value, k: &str) -> Result<String, PullRequestError> {
    v.get(k)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| PullRequestError(format!("Missing {k}")))
}
fn is_sha(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn valid_repo(s: &str) -> bool {
    let mut segments = s.split('/');
    segments.next().is_some_and(valid_repo_segment)
        && segments.next().is_some_and(valid_repo_segment)
        && segments.next().is_none()
}
fn valid_repo_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}
fn valid_pull_request_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.username().is_empty()
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let Some(mut segments) = url.path_segments() else {
        return false;
    };
    let (Some(owner), Some(repository), Some("pull"), Some(number), None) = (
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
    ) else {
        return false;
    };
    valid_repo_segment(owner)
        && valid_repo_segment(repository)
        && !number.is_empty()
        && number.bytes().all(|byte| byte.is_ascii_digit())
}
fn definite_launch_failure(error: &PullRequestError) -> bool {
    error.0.contains("launch failed (ENOENT)")
        || error.0.contains("launch failed (EACCES)")
        || error.0.contains("launch failed (ENOEXEC)")
}
fn map(s: &str) -> CheckState {
    if s == "success" {
        CheckState::Success
    } else if s == "pending" {
        CheckState::Pending
    } else {
        CheckState::Failure
    }
}
fn map_gitlab_pipeline(s: &str) -> CheckState {
    if s == "success" {
        CheckState::Success
    } else if s == "failed" || s == "canceled" {
        CheckState::Failure
    } else {
        CheckState::Pending
    }
}
fn gitlab_repo(o: &PullRequestOptions) -> Result<String, PullRequestError> {
    let s = req(o.repository_id.as_deref(), "GitLab repositoryId")?;
    if !s.split('/').all(valid_repo_segment) {
        return Err(PullRequestError("Invalid GitLab repositoryId".into()));
    }
    Ok(encode(s))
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
pub fn check_pull_request_checks_passed(
    status: Option<&PullRequestCheckStatus>,
) -> Result<(), String> {
    let Some(s) = status else {
        return Err("Pull request checks have not been verified.".into());
    };
    if s.state == CheckState::Success
        && !s.checks.is_empty()
        && s.checked_sha == s.current_head_sha
        && s.checks.iter().all(|c| c.state == CheckState::Success)
    {
        Ok(())
    } else {
        Err(format!(
            "Pull request checks are {:?}; merge is blocked.",
            s.state
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parsers_validate_full_head_sha() {
        let valid = format!(
            r#"{{"number":2,"title":"x","state":"OPEN","url":"https://github.com/a/b/pull/2","headRefOid":"{}","baseRepository":{{"nameWithOwner":"a/b"}}}}"#,
            "a".repeat(40)
        );
        assert_eq!(parse_github(&valid).unwrap().head_sha.unwrap().len(), 40);
        let invalid = valid.replace(&"a".repeat(40), "main");
        assert!(parse_github(&invalid).is_err());
    }
    #[test]
    fn merge_gate_requires_success_for_same_nonempty_sha() {
        let status = PullRequestCheckStatus {
            state: CheckState::Success,
            checked_sha: "a".repeat(40),
            current_head_sha: "b".repeat(40),
            checks: vec![Check {
                name: "tests".into(),
                state: CheckState::Success,
            }],
            reason: None,
        };
        assert!(check_pull_request_checks_passed(Some(&status)).is_err());
    }
    #[test]
    fn gitlab_writes_are_explicitly_unsupported() {
        let client = PullRequestClient::with_runner(
            |_: &CapturedCommandOptions| -> Result<
                crate::command_output::CapturedCommand,
                crate::command_output::CommandOutputError,
            > { panic!("unsupported write must not invoke runner") },
        );
        let options = PullRequestOptions {
            repository_path: "/repo".into(),
            provider: Some(PullRequestProvider::Gitlab),
            repository_id: None,
            pull_request_id: None,
            title: Some("x".into()),
            body: None,
            base: None,
            head: None,
            merge_method: None,
            timeout_ms: None,
        };
        let err = client.create(&options).unwrap_err();
        assert_eq!(err.outcome, MutationOutcome::Failed);
    }
    #[test]
    fn commit_status_failure_is_not_lost_when_status_list_is_empty() {
        use std::collections::VecDeque;
        use std::sync::{Arc, Mutex};

        let sha = "a".repeat(40);
        let pull_request = format!(
            r#"{{"number":1,"title":"test","state":"OPEN","url":"https://github.com/acme/app/pull/1","headRefOid":"{sha}","baseRepository":{{"nameWithOwner":"acme/app"}}}}"#
        );
        let outputs = Arc::new(Mutex::new(VecDeque::from([
            pull_request.clone(),
            r#"{"total_count":0,"check_runs":[]}"#.to_owned(),
            r#"{"state":"failure","total_count":0,"statuses":[]}"#.to_owned(),
            pull_request,
        ])));
        let runner = {
            let outputs = Arc::clone(&outputs);
            move |_: &CapturedCommandOptions| -> Result<
                crate::command_output::CapturedCommand,
                crate::command_output::CommandOutputError,
            > {
                Ok(crate::command_output::CapturedCommand {
                    exit_code: 0,
                    stdout: outputs.lock().unwrap().pop_front().unwrap(),
                    stderr: String::new(),
                    timed_out: false,
                    launch_error_code: None,
                    stdout_truncated: false,
                    stderr_truncated: false,
                })
            }
        };
        let client = PullRequestClient::with_runner(runner);
        let options = PullRequestOptions {
            repository_path: "/repo".into(),
            provider: Some(PullRequestProvider::Github),
            repository_id: None,
            pull_request_id: Some("1".into()),
            title: None,
            body: None,
            base: None,
            head: None,
            merge_method: None,
            timeout_ms: None,
        };

        assert_eq!(client.checks(&options).unwrap().state, CheckState::Failure);
    }

    #[test]
    fn validates_pr_urls_and_gitlab_pending_statuses() {
        assert!(valid_pull_request_url(
            "https://github.com/acme/repo/pull/12"
        ));
        assert!(!valid_pull_request_url(
            "https://github.com.evil.test/acme/repo/pull/12"
        ));
        assert!(!valid_pull_request_url(
            "https://github.com:444/acme/repo/pull/12"
        ));
        assert_eq!(map_gitlab_pipeline("running"), CheckState::Pending);
        assert_eq!(map_gitlab_pipeline("canceled"), CheckState::Failure);
    }

    #[test]
    fn rejects_non_scalar_pr_identifiers() {
        assert!(parse_github(
            r#"{"number":{"value":1},"title":"x","state":"OPEN","url":"https://github.com/a/b/pull/1"}"#
        )
        .is_err());
    }
}
