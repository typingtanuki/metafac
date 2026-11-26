use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use std::path::PathBuf;

const MAX_TIMEOUT: u64 = 300_000;
const MAX_ITEMS: usize = 100;

#[derive(Clone, Debug)]
pub struct GitHubContextOptions {
    pub repository_path: PathBuf,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubIssueContext {
    pub repository: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    pub body: String,
    pub body_truncated: bool,
    pub url: String,
    pub author: String,
    pub labels: Vec<String>,
    pub labels_truncated: bool,
    pub is_pull_request: bool,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubPullRequestContext {
    pub issue: GitHubIssueContext,
    pub head_sha: String,
    pub base_sha: String,
    pub head_branch: String,
    pub base_branch: String,
    pub head_repository: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubReviewComment {
    pub id: u64,
    pub author: String,
    pub path: String,
    pub body: String,
    pub body_truncated: bool,
    pub commit_sha: String,
    pub created_at: String,
    pub updated_at: String,
    pub in_reply_to_id: Option<u64>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubReviewComments {
    pub repository: String,
    pub pull_request_number: u64,
    pub head_sha: String,
    pub comments: Vec<GitHubReviewComment>,
    pub truncated: bool,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubFailedActionStep {
    pub name: String,
    pub name_truncated: bool,
    pub conclusion: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubFailedActionJob {
    pub name: String,
    pub name_truncated: bool,
    pub conclusion: String,
    pub failed_steps: Vec<GitHubFailedActionStep>,
    pub steps_truncated: bool,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubFailedActionsContext {
    pub repository: String,
    pub run_id: u64,
    pub head_sha: String,
    pub workflow_name: String,
    pub event: String,
    pub conclusion: String,
    pub url: String,
    pub jobs: Vec<GitHubFailedActionJob>,
    pub jobs_truncated: bool,
    pub log_summary: String,
    pub log_truncated: bool,
}
#[derive(Debug)]
pub struct GitHubContextError(pub String);
impl std::fmt::Display for GitHubContextError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for GitHubContextError {}

pub struct GitHubContextClient<R = SystemCapturedCommandRunner> {
    runner: R,
}
impl GitHubContextClient<SystemCapturedCommandRunner> {
    pub fn new() -> Self {
        Self {
            runner: SystemCapturedCommandRunner,
        }
    }
}

impl Default for GitHubContextClient<SystemCapturedCommandRunner> {
    fn default() -> Self {
        Self::new()
    }
}
impl<R: CapturedCommandRunner> GitHubContextClient<R> {
    pub fn with_runner(runner: R) -> Self {
        Self { runner }
    }
    pub fn read_issue(
        &self,
        o: &GitHubContextOptions,
        n: u64,
    ) -> Result<GitHubIssueContext, GitHubContextError> {
        if n == 0 {
            return Err(GitHubContextError("Issue number must be positive".into()));
        }
        let (repo, cwd, timeout) = self.repository(o)?;
        let query = "{number,title,state,body:((.body // \"\")[0:4001]),url:.html_url,author:.user.login,labels:[.labels[:21][].name],isPullRequest:(.pull_request != null)}";
        let v = parse(&self.invoke(
            o,
            vec![
                "api".into(),
                format!("repos/{repo}/issues/{n}"),
                "--jq".into(),
                query.into(),
            ],
        )?)?;
        let result = issue(&v, &repo)?;
        if result.number != n {
            return Err(GitHubContextError(
                "GitHub returned a different issue number".into(),
            ));
        }
        let _ = (cwd, timeout);
        Ok(result)
    }
    pub fn read_pull_request(
        &self,
        o: &GitHubContextOptions,
        n: u64,
    ) -> Result<GitHubPullRequestContext, GitHubContextError> {
        if n == 0 {
            return Err(GitHubContextError(
                "Pull request number must be positive".into(),
            ));
        }
        let (repo, _, _) = self.repository(o)?;
        let query = "{number,title,state,body:((.body // \"\")[0:4001]),url:.html_url,author:.user.login,labels:[.labels[:21][].name],isPullRequest:true,head:{sha:.head.sha,ref:.head.ref,repository:.head.repo.full_name},base:{sha:.base.sha,ref:.base.ref,repository:.base.repo.full_name}}";
        let v = parse(&self.invoke(
            o,
            vec![
                "api".into(),
                format!("repos/{repo}/pulls/{n}"),
                "--jq".into(),
                query.into(),
            ],
        )?)?;
        let common = issue(&v, &repo)?;
        if common.number != n {
            return Err(GitHubContextError(
                "GitHub returned a different pull request number".into(),
            ));
        }
        let base = v
            .get("base")
            .ok_or_else(|| GitHubContextError("Incomplete pull request refs".into()))?;
        let head = v
            .get("head")
            .ok_or_else(|| GitHubContextError("Incomplete pull request refs".into()))?;
        let base_repo = text(base, "repository")?;
        if !base_repo.eq_ignore_ascii_case(&repo) {
            return Err(GitHubContextError(
                "Pull request base repository does not match selected repository".into(),
            ));
        }
        let mut common = common;
        common.is_pull_request = true;
        Ok(GitHubPullRequestContext {
            issue: common,
            head_sha: sha(text(head, "sha")?)?,
            base_sha: sha(text(base, "sha")?)?,
            head_branch: text(head, "ref")?.into(),
            base_branch: text(base, "ref")?.into(),
            head_repository: head
                .get("repository")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }
    pub fn read_review_comments(
        &self,
        o: &GitHubContextOptions,
        n: u64,
        expected: &str,
        max: usize,
    ) -> Result<GitHubReviewComments, GitHubContextError> {
        if max == 0 || max > MAX_ITEMS {
            return Err(GitHubContextError(
                "Review comment limit must be between 1 and 100".into(),
            ));
        }
        let expected = sha(expected)?;
        let initial = self.read_pull_request(o, n)?;
        if initial.head_sha != expected {
            return Err(GitHubContextError("Pull request head changed".into()));
        }
        let repo = initial.issue.repository.clone();
        let query = "[.[] | {id,author:.user.login,path,body:(.body[0:2001]),commitSha:.commit_id,createdAt:.created_at,updatedAt:.updated_at,in_reply_to_id}]";
        let v = parse(&self.invoke(
            o,
            vec![
                "api".into(),
                format!("repos/{repo}/pulls/{n}/comments?per_page=100"),
                "--jq".into(),
                query.into(),
            ],
        )?)?;
        let list = v
            .as_array()
            .ok_or_else(|| GitHubContextError("Invalid pull request review comments".into()))?;
        let mut comments = Vec::new();
        for c in list.iter().take(max) {
            let (body, body_truncated) = clip(text(c, "body")?, 2000);
            comments.push(GitHubReviewComment {
                id: number(c, "id")?,
                author: text(c, "author")?.into(),
                path: text(c, "path")?.into(),
                body,
                body_truncated,
                commit_sha: sha(text(c, "commitSha")?)?,
                created_at: text(c, "createdAt")?.into(),
                updated_at: text(c, "updatedAt")?.into(),
                in_reply_to_id: c.get("in_reply_to_id").and_then(Value::as_u64),
            });
        }
        let current = self.read_pull_request(o, n)?;
        if current.head_sha != expected {
            return Err(GitHubContextError(
                "Pull request head changed while reading comments".into(),
            ));
        }
        Ok(GitHubReviewComments {
            repository: repo,
            pull_request_number: n,
            head_sha: expected,
            comments,
            truncated: list.len() > max || list.len() >= MAX_ITEMS,
        })
    }
    fn invoke(
        &self,
        options: &GitHubContextOptions,
        args: Vec<String>,
    ) -> Result<String, GitHubContextError> {
        let timeout = options.timeout_ms.unwrap_or(30_000);
        if options.repository_path.as_os_str().is_empty()
            || !(1_000..=MAX_TIMEOUT).contains(&timeout)
        {
            return Err(GitHubContextError(
                "Invalid GitHub context options".to_owned(),
            ));
        }
        let output = self
            .runner
            .run(&CapturedCommandOptions {
                file: "gh".into(),
                args,
                cwd: options.repository_path.clone(),
                timeout_ms: timeout,
                max_output_bytes: 1_048_576,
                capture_tail: false,
            })
            .map_err(|error| GitHubContextError(error.to_string()))?;
        if output.timed_out {
            return Err(GitHubContextError("gh timed out".to_owned()));
        }
        if let Some(code) = output.launch_error_code {
            return Err(GitHubContextError(if code == "ENOENT" {
                "gh is not installed".to_owned()
            } else {
                format!("gh failed ({code})")
            }));
        }
        if output.exit_code != 0 {
            return Err(GitHubContextError("GitHub CLI failed".to_owned()));
        }
        if output.stdout_truncated || output.stderr_truncated {
            return Err(GitHubContextError(
                "GitHub response exceeded 1 MiB".to_owned(),
            ));
        }
        Ok(output.stdout.trim().to_owned())
    }

    fn invoke_logs(
        &self,
        options: &GitHubContextOptions,
        args: Vec<String>,
    ) -> Result<(String, bool), GitHubContextError> {
        let timeout = options.timeout_ms.unwrap_or(30_000);
        if !(1_000..=MAX_TIMEOUT).contains(&timeout) {
            return Err(GitHubContextError(
                "Invalid GitHub context timeout".to_owned(),
            ));
        }
        let output = self
            .runner
            .run(&CapturedCommandOptions {
                file: "gh".into(),
                args,
                cwd: options.repository_path.clone(),
                timeout_ms: timeout,
                max_output_bytes: 512 * 1024,
                capture_tail: true,
            })
            .map_err(|error| GitHubContextError(error.to_string()))?;
        if output.timed_out {
            return Err(GitHubContextError("gh timed out".to_owned()));
        }
        if output.launch_error_code.is_some() || output.exit_code != 0 {
            return Err(GitHubContextError("GitHub CLI failed".to_owned()));
        }
        Ok((output.stdout, output.stdout_truncated))
    }
    fn repository(
        &self,
        o: &GitHubContextOptions,
    ) -> Result<(String, PathBuf, u64), GitHubContextError> {
        let cwd = o.repository_path.clone();
        let timeout = o.timeout_ms.unwrap_or(30_000);
        if cwd.as_os_str().is_empty() {
            return Err(GitHubContextError("Repository path is required".into()));
        }
        let name = field(
            &parse(&self.invoke(
                o,
                vec![
                    "repo".into(),
                    "view".into(),
                    "--json".into(),
                    "nameWithOwner".into(),
                ],
            )?)?,
            "nameWithOwner",
        )?
        .to_owned();
        if !valid_repo(&name) {
            return Err(GitHubContextError("Invalid repository name".into()));
        }
        Ok((name, cwd, timeout))
    }
    pub fn read_failed_actions_run(
        &self,
        o: &GitHubContextOptions,
        run_id: u64,
        expected_head: &str,
    ) -> Result<GitHubFailedActionsContext, GitHubContextError> {
        if run_id == 0 {
            return Err(GitHubContextError("Actions run ID must be positive".into()));
        }
        let expected = sha(expected_head)?;
        let (repo, _, _) = self.repository(o)?;
        let run=parse(&self.invoke(o,vec!["api".into(),format!("repos/{repo}/actions/runs/{run_id}"),"--jq".into(),"{id,head_sha,workflow_name,event,conclusion,html_url,repository:.repository.full_name}".into()])?)?;
        if number(&run, "id")? != run_id {
            return Err(GitHubContextError(
                "GitHub returned a different Actions run ID".into(),
            ));
        }
        if !field(&run, "repository")?.eq_ignore_ascii_case(&repo) {
            return Err(GitHubContextError(
                "Actions run repository does not match selected repository".into(),
            ));
        }
        let head = sha(field(&run, "head_sha")?)?;
        if head != expected {
            return Err(GitHubContextError("Actions run head changed".into()));
        }
        let conclusion = field(&run, "conclusion")?.to_owned();
        if !["failure", "timed_out", "action_required", "startup_failure"]
            .contains(&conclusion.as_str())
        {
            return Err(GitHubContextError(
                "Failed-run evidence requires a failed run".into(),
            ));
        }
        let jobs=parse(&self.invoke(o,vec!["api".into(),format!("repos/{repo}/actions/runs/{run_id}/jobs?per_page=100"),"--jq".into(),"{total_count,jobs:[.jobs[:100][] | {name:(.name[0:200]),nameTruncated:(.name|length>200),conclusion,steps:[.steps[:20][] | {name:(.name[0:200]),nameTruncated:(.name|length>200),conclusion}],stepsTruncated:(.steps|length>20)}]}".into()])?)?;
        let jobs = jobs_context(&jobs)?;
        let (raw, byte_truncated) = self.invoke_logs(
            o,
            vec![
                "run".into(),
                "view".into(),
                run_id.to_string(),
                "--repo".into(),
                repo.clone(),
                "--log-failed".into(),
            ],
        )?;
        let (summary, char_truncated) = clip(&raw, 8000);
        let summary = crate::process_diagnostics::sanitize_diagnostic_text(&summary, 8000);
        Ok(GitHubFailedActionsContext {
            repository: repo,
            run_id,
            head_sha: head,
            workflow_name: field(&run, "workflow_name")?.into(),
            event: field(&run, "event")?.into(),
            conclusion,
            url: field(&run, "html_url")?.into(),
            jobs: jobs.0,
            jobs_truncated: jobs.1,
            log_summary: summary,
            log_truncated: byte_truncated || char_truncated,
        })
    }
}
fn jobs_context(v: &Value) -> Result<(Vec<GitHubFailedActionJob>, bool), GitHubContextError> {
    let list = v
        .get("jobs")
        .and_then(Value::as_array)
        .ok_or_else(|| GitHubContextError("Invalid workflow jobs".into()))?;
    let total = v
        .get("total_count")
        .and_then(Value::as_u64)
        .ok_or_else(|| GitHubContextError("Invalid workflow job count".into()))?;
    let mut out = Vec::new();
    for job in list {
        let name = job
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| GitHubContextError("Incomplete workflow job".into()))?;
        let name_truncated = job
            .get("nameTruncated")
            .and_then(Value::as_bool)
            .ok_or_else(|| GitHubContextError("Incomplete workflow job".into()))?;
        let steps_truncated = job
            .get("stepsTruncated")
            .and_then(Value::as_bool)
            .ok_or_else(|| GitHubContextError("Incomplete workflow job".into()))?;
        let conclusion = job.get("conclusion").and_then(Value::as_str).unwrap_or("");
        let steps = job
            .get("steps")
            .and_then(Value::as_array)
            .ok_or_else(|| GitHubContextError("Invalid workflow steps".into()))?;
        let mut failed = Vec::new();
        for step in steps {
            let step_name = step
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| GitHubContextError("Incomplete workflow step".into()))?;
            let step_name_truncated = step
                .get("nameTruncated")
                .and_then(Value::as_bool)
                .ok_or_else(|| GitHubContextError("Incomplete workflow step".into()))?;
            let c = step.get("conclusion").and_then(Value::as_str).unwrap_or("");
            if ["failure", "timed_out", "action_required", "startup_failure"].contains(&c) {
                failed.push(GitHubFailedActionStep {
                    name: step_name.into(),
                    name_truncated: step_name_truncated,
                    conclusion: c.into(),
                });
            }
        }
        if ["failure", "timed_out", "action_required", "startup_failure"].contains(&conclusion) {
            out.push(GitHubFailedActionJob {
                name: name.into(),
                name_truncated,
                conclusion: conclusion.into(),
                failed_steps: failed,
                steps_truncated,
            });
        }
    }
    let truncated = total > list.len() as u64 || out.len() > 20 || list.len() == MAX_ITEMS;
    out.truncate(20);
    Ok((out, truncated))
}
fn parse(s: &str) -> Result<Value, GitHubContextError> {
    serde_json::from_str(s).map_err(|_| GitHubContextError("Invalid GitHub JSON".into()))
}
fn text<'a>(v: &'a Value, p: &str) -> Result<&'a str, GitHubContextError> {
    let pointer = format!("/{}", p.replace('.', "/"));
    v.pointer(&pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty() && !s.contains('\0'))
        .ok_or_else(|| GitHubContextError(format!("Missing {p}")))
}
fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str, GitHubContextError> {
    text(v, k)
}
fn number(v: &Value, k: &str) -> Result<u64, GitHubContextError> {
    v.get(k)
        .and_then(Value::as_u64)
        .filter(|n| *n > 0)
        .ok_or_else(|| GitHubContextError(format!("Invalid {k}")))
}
fn sha(s: &str) -> Result<String, GitHubContextError> {
    if (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(s.to_ascii_lowercase())
    } else {
        Err(GitHubContextError("Expected full Git SHA".into()))
    }
}
fn valid_repo(s: &str) -> bool {
    let mut p = s.split('/');
    p.next().is_some_and(|x| !x.is_empty())
        && p.next().is_some_and(|x| !x.is_empty())
        && p.next().is_none()
}
fn clip(s: &str, n: usize) -> (String, bool) {
    let end = s.char_indices().nth(n).map(|(i, _)| i).unwrap_or(s.len());
    (s[..end].into(), end < s.len())
}
fn issue(v: &Value, repo: &str) -> Result<GitHubIssueContext, GitHubContextError> {
    let labels = v
        .get("labels")
        .and_then(Value::as_array)
        .ok_or_else(|| GitHubContextError("Invalid issue labels".into()))?;
    let labels = labels
        .iter()
        .map(|x| {
            x.as_str()
                .map(str::to_owned)
                .ok_or_else(|| GitHubContextError("Invalid issue label".into()))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let body_value = v.get("body").and_then(Value::as_str).unwrap_or("");
    let (body, body_truncated) = clip(body_value, 4000);
    Ok(GitHubIssueContext {
        repository: repo.into(),
        number: number(v, "number")?,
        title: text(v, "title")?.into(),
        state: text(v, "state")?.into(),
        body,
        body_truncated: body_truncated || body_value.len() > 4000,
        url: text(v, "url")?.into(),
        author: text(v, "author")?.into(),
        labels_truncated: labels.len() > 20,
        labels: labels.into_iter().take(20).collect(),
        is_pull_request: v
            .get("isPullRequest")
            .and_then(Value::as_bool)
            .ok_or_else(|| GitHubContextError("Missing pull request marker".into()))?,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sha_requires_exact_full_revision() {
        assert_eq!(sha(&"A".repeat(40)).unwrap(), "a".repeat(40));
        assert!(sha("main").is_err());
    }
    #[test]
    fn failed_jobs_keep_only_failure_conclusions() {
        let v:Value=serde_json::from_str(r#"{"total_count":2,"jobs":[{"name":"tests","nameTruncated":false,"conclusion":"failure","stepsTruncated":false,"steps":[{"name":"ok","nameTruncated":false,"conclusion":"success"},{"name":"bad","nameTruncated":false,"conclusion":"failure"}]},{"name":"build","nameTruncated":false,"conclusion":"success","stepsTruncated":false,"steps":[]}]}"#).unwrap();
        let (jobs, truncated) = jobs_context(&v).unwrap();
        assert!(!truncated);
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].failed_steps[0].name, "bad");
    }
    #[test]
    fn action_logs_are_sanitized_and_bounded() {
        let safe = crate::process_diagnostics::sanitize_diagnostic_text(
            "token=ghp_abcdefghijklmnopqrstuvwxyz1234567890",
            8000,
        );
        assert!(!safe.contains("ghp_"));
        let (value, truncated) = clip(&"x".repeat(9000), 8000);
        assert!(truncated);
        assert_eq!(value.len(), 8000);
    }
}
