//! Bounded, shell-free access to the Beads CLI.

use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use std::path::{Path, PathBuf};

const TIMEOUT_MS: u64 = 30_000;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClosedBeadsIssue {
    pub id: String,
    pub title: String,
    pub description: String,
    pub acceptance_criteria: Option<String>,
    pub design: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LinkedFinding {
    pub id: String,
    pub title: String,
    pub description: String,
}

fn run(
    runner: &dyn CapturedCommandRunner,
    repository_path: &Path,
    args: Vec<String>,
) -> Result<String, String> {
    let result = runner
        .run(&CapturedCommandOptions {
            file: PathBuf::from("bd"),
            args,
            cwd: repository_path.to_path_buf(),
            timeout_ms: TIMEOUT_MS,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| "bd failed".to_owned())?;
    if result.timed_out {
        return Err("bd timed out".to_owned());
    }
    if result.launch_error_code.is_some() {
        return Err("bd is not installed".to_owned());
    }
    if result.stdout_truncated || result.stderr_truncated || result.stdout.len() > MAX_OUTPUT_BYTES
    {
        return Err("bd output exceeded the 1 MiB limit".to_owned());
    }
    if result.exit_code != 0 {
        return Err(
            if result
                .stderr
                .to_ascii_lowercase()
                .contains("no beads project found")
            {
                "no beads project found".to_owned()
            } else {
                "bd failed".to_owned()
            },
        );
    }
    Ok(result.stdout.trim().to_owned())
}

fn command_args(repository_path: &Path, args: &[&str]) -> Vec<String> {
    let mut result = vec![
        "-C".to_owned(),
        repository_path.to_string_lossy().into_owned(),
    ];
    result.extend(args.iter().map(|arg| (*arg).to_owned()));
    result
}

pub fn has_beads_workspace(repository_path: &Path) -> Result<bool, String> {
    has_beads_workspace_with_runner(repository_path, &SystemCapturedCommandRunner)
}

pub fn has_beads_workspace_with_runner(
    repository_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<bool, String> {
    match run(
        runner,
        repository_path,
        command_args(repository_path, &["where", "--json"]),
    ) {
        Ok(_) => Ok(true),
        Err(error) if error == "no beads project found" => Ok(false),
        Err(error) => Err(error),
    }
}

pub fn create_or_recover_feature_bead(
    repository_path: &Path,
    prompt: &str,
    external_ref: &str,
) -> Result<(String, bool), String> {
    create_or_recover_feature_bead_with_runner(
        repository_path,
        prompt,
        external_ref,
        &SystemCapturedCommandRunner,
    )
}

pub fn create_or_recover_feature_bead_with_runner(
    repository_path: &Path,
    prompt: &str,
    external_ref: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<(String, bool), String> {
    let output = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &["list", "--all", "--external-ref", external_ref, "--json"],
        ),
    )?;
    let issues: Value = serde_json::from_str(&output).map_err(|_| {
        "Beads returned invalid JSON while checking for an existing feature issue".to_owned()
    })?;
    let entries = issues.as_array().ok_or_else(|| {
        "Beads returned invalid JSON while checking for an existing feature issue".to_owned()
    })?;
    if entries.iter().any(|issue| {
        issue.get("id").and_then(Value::as_str).is_none()
            || issue.get("status").and_then(Value::as_str).is_none()
    }) {
        return Err(
            "Beads returned invalid JSON while checking for an existing feature issue".to_owned(),
        );
    }
    let active: Vec<&Value> = entries
        .iter()
        .filter(|issue| issue["status"] != "closed")
        .collect();
    if active.len() > 1 {
        let ids = active
            .iter()
            .filter_map(|issue| issue["id"].as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Multiple active feature beads already match this request: {ids}"
        ));
    }
    if let Some(issue) = active.first() {
        let status = issue["status"].as_str().unwrap_or_default();
        if status != "open" && status != "in_progress" {
            return Err(format!(
                "Matching feature bead {} is {status}; inspect it before continuing",
                issue["id"].as_str().unwrap_or_default()
            ));
        }
        return Ok((issue["id"].as_str().unwrap_or_default().to_owned(), true));
    }
    if !entries.is_empty() {
        let ids = entries
            .iter()
            .filter_map(|issue| issue["id"].as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "A closed feature bead already matches this request: {ids}; inspect it before starting again"
        ));
    }
    let title = prompt.lines().next().unwrap_or_default().trim();
    let title: String = title.chars().take(100).collect();
    let title = if title.is_empty() {
        "Implement requested feature"
    } else {
        &title
    };
    let id = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &[
                "create",
                "--title",
                title,
                "--description",
                prompt,
                "--type",
                "feature",
                "--external-ref",
                external_ref,
                "--silent",
            ],
        ),
    )?;
    if id.is_empty() {
        return Err("Beads did not return the created issue ID".to_owned());
    }
    Ok((id, false))
}

pub fn close_feature_bead(repository_path: &Path, id: &str) -> Result<(), String> {
    close_feature_bead_with_runner(repository_path, id, &SystemCapturedCommandRunner)
}

pub fn close_feature_bead_with_runner(
    repository_path: &Path,
    id: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<(), String> {
    let output = run(
        runner,
        repository_path,
        command_args(repository_path, &["show", id, "--json"]),
    )?;
    let value: Value = serde_json::from_str(&output).map_err(|_| {
        format!("Cannot recover feature bead {id}: Beads returned invalid issue data")
    })?;
    let issues = value.as_array().cloned().unwrap_or_else(|| vec![value]);
    if issues.len() != 1
        || issues[0]["id"].as_str() != Some(id)
        || issues[0]["status"].as_str().is_none()
    {
        return Err(format!(
            "Cannot recover feature bead {id}: Beads returned invalid issue data"
        ));
    }
    if issues[0]["status"] != "closed" {
        run(
            runner,
            repository_path,
            command_args(
                repository_path,
                &[
                    "close",
                    id,
                    "--reason",
                    "Implemented and committed by software factory",
                ],
            ),
        )?;
    }
    Ok(())
}

pub fn parse_closed_beads(output: &str) -> Result<Vec<ClosedBeadsIssue>, String> {
    let issues: Value = serde_json::from_str(output)
        .map_err(|_| "Beads returned an invalid closed-issue list".to_owned())?;
    let entries = issues
        .as_array()
        .ok_or_else(|| "Beads returned an invalid closed-issue list".to_owned())?;
    Ok(entries
        .iter()
        .filter(|issue| {
            issue.is_object()
                && issue["status"] == "closed"
                && issue["id"].is_string()
                && issue["title"].is_string()
        })
        .map(|issue| ClosedBeadsIssue {
            id: issue["id"].as_str().unwrap_or_default().to_owned(),
            title: issue["title"].as_str().unwrap_or_default().to_owned(),
            description: issue["description"].as_str().unwrap_or_default().to_owned(),
            acceptance_criteria: issue["acceptance_criteria"].as_str().map(str::to_owned),
            design: issue["design"].as_str().map(str::to_owned),
        })
        .collect())
}

pub fn list_closed_beads(repository_path: &Path) -> Result<Vec<ClosedBeadsIssue>, String> {
    list_closed_beads_with_runner(repository_path, &SystemCapturedCommandRunner)
}

pub fn list_closed_beads_with_runner(
    repository_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<Vec<ClosedBeadsIssue>, String> {
    let output = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &["list", "--status", "closed", "--json", "-n", "0"],
        ),
    )?;
    parse_closed_beads(&output)
}

pub fn read_closed_bead(
    repository_path: &Path,
    id: &str,
) -> Result<Option<ClosedBeadsIssue>, String> {
    read_closed_bead_with_runner(repository_path, id, &SystemCapturedCommandRunner)
}

pub fn read_closed_bead_with_runner(
    repository_path: &Path,
    id: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<Option<ClosedBeadsIssue>, String> {
    let output = run(
        runner,
        repository_path,
        command_args(repository_path, &["show", id, "--json"]),
    )?;
    let entries: Value = serde_json::from_str(&output)
        .map_err(|_| format!("Selected Bead {id} is no longer closed or could not be loaded"))?;
    let array = entries.as_array().cloned().unwrap_or_else(|| vec![entries]);
    let values = serde_json::to_string(&array)
        .map_err(|_| "Beads returned an invalid closed-issue list".to_owned())?;
    Ok(parse_closed_beads(&values)?
        .into_iter()
        .find(|bead| bead.id == id))
}

pub fn find_existing_finding(
    repository_path: &Path,
    external_ref: &str,
) -> Result<Option<String>, String> {
    find_existing_finding_with_runner(repository_path, external_ref, &SystemCapturedCommandRunner)
}

pub fn find_existing_finding_with_runner(
    repository_path: &Path,
    external_ref: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<Option<String>, String> {
    let output = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &["list", "--all", "--external-ref", external_ref, "--json"],
        ),
    )?;
    let issues: Value = serde_json::from_str(&output).map_err(|_| {
        "Beads returned invalid JSON while checking for an existing finding".to_owned()
    })?;
    let entries = issues.as_array().ok_or_else(|| {
        "Beads returned invalid JSON while checking for an existing finding".to_owned()
    })?;
    if entries.iter().any(|issue| issue["id"].as_str().is_none()) {
        return Err(
            "Beads returned invalid JSON while checking for an existing finding".to_owned(),
        );
    }
    if entries.len() > 1 {
        let ids = entries
            .iter()
            .filter_map(|issue| issue["id"].as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Multiple Beads issues already use finding reference {external_ref}: {ids}"
        ));
    }
    Ok(entries
        .first()
        .and_then(|issue| issue["id"].as_str())
        .map(str::to_owned))
}

pub fn list_linked_findings(
    repository_path: &Path,
    source_bead_id: &str,
) -> Result<Vec<LinkedFinding>, String> {
    list_linked_findings_with_runner(
        repository_path,
        source_bead_id,
        &SystemCapturedCommandRunner,
    )
}

pub fn list_linked_findings_with_runner(
    repository_path: &Path,
    source_bead_id: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<Vec<LinkedFinding>, String> {
    let output = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &["show", source_bead_id, "--refs", "--json"],
        ),
    )?;
    let response: Value = serde_json::from_str(&output)
        .map_err(|_| "Beads returned invalid linked-issue data".to_owned())?;
    let map = response
        .as_object()
        .ok_or_else(|| "Beads returned invalid linked-issue data".to_owned())?;
    let Some(references) = map.get(source_bead_id) else {
        return Ok(Vec::new());
    };
    let references = references
        .as_array()
        .ok_or_else(|| "Beads returned invalid linked-issue data".to_owned())?;
    let mut findings = Vec::new();
    for issue in references.iter().filter(|issue| {
        issue["issue_type"] == "bug" && issue["dependency_type"] == "discovered-from"
    }) {
        let id = issue["id"]
            .as_str()
            .ok_or_else(|| "Beads returned incomplete linked finding data".to_owned())?;
        let title = issue["title"]
            .as_str()
            .ok_or_else(|| "Beads returned incomplete linked finding data".to_owned())?;
        findings.push(LinkedFinding {
            id: id.to_owned(),
            title: title.to_owned(),
            description: issue["description"].as_str().unwrap_or_default().to_owned(),
        });
    }
    Ok(findings)
}

pub fn create_finding_bead(
    repository_path: &Path,
    bead_id: &str,
    title: &str,
    description: &str,
    external_ref: &str,
) -> Result<String, String> {
    create_finding_bead_with_runner(
        repository_path,
        bead_id,
        title,
        description,
        external_ref,
        &SystemCapturedCommandRunner,
    )
}

pub fn create_finding_bead_with_runner(
    repository_path: &Path,
    bead_id: &str,
    title: &str,
    description: &str,
    external_ref: &str,
    runner: &dyn CapturedCommandRunner,
) -> Result<String, String> {
    let output = run(
        runner,
        repository_path,
        command_args(
            repository_path,
            &[
                "create",
                "--title",
                title,
                "--description",
                description,
                "--type",
                "bug",
                "--priority",
                "2",
                "--deps",
                &format!("discovered-from:{bead_id}"),
                "--external-ref",
                external_ref,
                "--silent",
            ],
        ),
    )?;
    if output.is_empty() {
        return Err("Beads did not return the created issue ID".to_owned());
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CapturedCommandOptions};
    use std::sync::{Arc, Mutex};

    fn response(stdout: &str) -> CapturedCommand {
        CapturedCommand {
            exit_code: 0,
            stdout: stdout.to_owned(),
            stderr: String::new(),
            timed_out: false,
            launch_error_code: None,
            stdout_truncated: false,
            stderr_truncated: false,
        }
    }

    #[test]
    fn refuses_ambiguous_feature_and_finding_references() {
        let calls = Arc::new(Mutex::new(0));
        let runner = {
            let calls = Arc::clone(&calls);
            move |_: &CapturedCommandOptions| {
                *calls.lock().unwrap() += 1;
                Ok(response(
                    r#"[{"id":"a","status":"open"},{"id":"b","status":"in_progress"}]"#,
                ))
            }
        };
        let error =
            create_or_recover_feature_bead_with_runner(Path::new("."), "task", "ref", &runner)
                .unwrap_err();
        assert!(error.contains("Multiple active"));
        assert_eq!(*calls.lock().unwrap(), 1);
        let runner = |_: &CapturedCommandOptions| Ok(response(r#"[{"id":"a"},{"id":"b"}]"#));
        assert!(
            find_existing_finding_with_runner(Path::new("."), "ref", &runner)
                .unwrap_err()
                .contains("Multiple Beads issues")
        );
    }

    #[test]
    fn rejects_invalid_json_and_bounds_cli_output() {
        let runner = |_: &CapturedCommandOptions| Ok(response("not json"));
        assert!(parse_closed_beads("{").is_err());
        assert!(list_closed_beads_with_runner(Path::new("."), &runner).is_err());
        let runner = |_: &CapturedCommandOptions| {
            let mut result = response("[]");
            result.stdout_truncated = true;
            Ok(result)
        };
        assert!(
            has_beads_workspace_with_runner(Path::new("."), &runner)
                .unwrap_err()
                .contains("1 MiB")
        );
    }

    #[test]
    fn parses_only_closed_issues_and_linked_findings() {
        let parsed = parse_closed_beads(r#"[{"id":"1","title":"Closed","status":"closed"},{"id":"2","title":"Open","status":"open"}]"#).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, "1");
    }
}
