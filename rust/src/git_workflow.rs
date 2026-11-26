//! Shell-free Git branch, backport, merge, and push operations.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::sanitize_diagnostic_text;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct GitWorkflowOptions {
    pub repository_path: PathBuf,
    pub branch: Option<String>,
    pub base_branch: Option<String>,
    pub remote: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct BackportOptions {
    pub repository_path: PathBuf,
    pub source_commit: String,
    pub target_branch: String,
    pub backport_branch: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BranchResult {
    pub operation: &'static str,
    pub branch: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MergeResult {
    pub operation: &'static str,
    pub base_branch: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BackportResult {
    pub operation: &'static str,
    pub status: BackportStatus,
    pub source_commit: String,
    pub target_branch: String,
    pub backport_branch: String,
    pub result_commit: Option<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BackportStatus {
    Ready,
    Conflict,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PushResult {
    pub operation: &'static str,
    pub status: PushStatus,
    pub remote: String,
    pub branch: String,
    pub reason: Option<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PushStatus {
    Succeeded,
    Uncertain,
}

fn validate(path: &Path, timeout: Option<u64>) -> Result<u64, String> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("Repository path is required".into());
    }
    let timeout = timeout.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Git timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}
fn ref_name(value: Option<&str>, label: &str) -> Result<String, String> {
    let value = value
        .ok_or_else(|| format!("{label} is required and must be a valid Git ref"))?
        .trim();
    if value.is_empty() || value.starts_with('-') || value.contains('\0') {
        return Err(format!("{label} is required and must be a valid Git ref"));
    }
    Ok(value.to_owned())
}
fn run(
    runner: &dyn CommandRunner,
    path: &Path,
    timeout: u64,
    args: &[&str],
) -> Result<String, String> {
    let root = if path.is_absolute() {
        path.to_owned()
    } else {
        std::env::current_dir()
            .map_err(|error| error.to_string())?
            .join(path)
    };
    let mut git_args = vec!["-C".to_owned(), root.to_string_lossy().into_owned()];
    git_args.extend(args.iter().map(|arg| (*arg).to_owned()));
    let output = runner
        .run(&CommandOutputOptions {
            file: "git".into(),
            args: git_args,
            cwd: root,
            tail_lines: Some(0),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    read_output(output)
}
fn read_output(output: CommandOutput) -> Result<String, String> {
    let content = match fs::metadata(&output.output_file) {
        Ok(metadata) if metadata.len() > MAX_OUTPUT_BYTES as u64 => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Git output exceeded the configured limit",
        )),
        Ok(_) => fs::read_to_string(&output.output_file),
        Err(error) => Err(error),
    };
    if let Some(parent) = output.output_file.parent() {
        let _ = fs::remove_dir_all(parent);
    }
    let text = content.map_err(|error| error.to_string())?;
    if output.exit_code != 0 || output.timed_out || output.launch_error_code.is_some() {
        return Err(format!(
            "Git operation failed (status {}): {}",
            output.exit_code,
            sanitize_diagnostic_text(text.trim(), 1_000)
        ));
    }
    Ok(text.trim().to_owned())
}

pub fn change_branch(
    options: &GitWorkflowOptions,
    runner: &dyn CommandRunner,
) -> Result<BranchResult, String> {
    let timeout = validate(&options.repository_path, options.timeout_ms)?;
    let branch = ref_name(options.branch.as_deref(), "Branch")?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &branch],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["switch", "--", &branch],
    )?;
    Ok(BranchResult {
        operation: "change-branch",
        branch,
    })
}
pub fn create_branch(
    options: &GitWorkflowOptions,
    runner: &dyn CommandRunner,
) -> Result<BranchResult, String> {
    let timeout = validate(&options.repository_path, options.timeout_ms)?;
    let branch = ref_name(options.branch.as_deref(), "Branch")?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &branch],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["switch", "-c", &branch],
    )?;
    Ok(BranchResult {
        operation: "create-branch",
        branch,
    })
}
pub fn prepare_backport(
    options: &BackportOptions,
    runner: &dyn CommandRunner,
) -> Result<BackportResult, String> {
    let timeout = validate(&options.repository_path, options.timeout_ms)?;
    let source = ref_name(Some(&options.source_commit), "Source commit")?;
    let target = ref_name(Some(&options.target_branch), "Target branch")?;
    let branch = ref_name(Some(&options.backport_branch), "Backport branch")?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &target],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &branch],
    )?;
    let resolved = run(
        runner,
        &options.repository_path,
        timeout,
        &["rev-parse", "--verify", &format!("{source}^{{commit}}")],
    )?;
    if !matches!(resolved.len(), 40 | 64)
        || !resolved.bytes().all(|byte| byte.is_ascii_hexdigit())
        || !resolved.eq_ignore_ascii_case(&source)
    {
        return Err("Source commit must be an exact full commit SHA".into());
    }
    let target_ref = format!("refs/heads/{target}");
    run(
        runner,
        &options.repository_path,
        timeout,
        &["show-ref", "--verify", "--quiet", &target_ref],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["switch", "--create", &branch, &target_ref],
    )?;
    let status = match run(
        runner,
        &options.repository_path,
        timeout,
        &["cherry-pick", "--no-edit", &resolved],
    ) {
        Ok(_) => BackportStatus::Ready,
        Err(cherry_error) => {
            if run(
                runner,
                &options.repository_path,
                timeout,
                &["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"],
            )
            .is_err()
            {
                return Err(cherry_error);
            }
            BackportStatus::Conflict
        }
    };
    let result_commit = if status == BackportStatus::Ready {
        Some(run(
            runner,
            &options.repository_path,
            timeout,
            &["rev-parse", "HEAD"],
        )?)
    } else {
        None
    };
    Ok(BackportResult {
        operation: "prepare-backport",
        status,
        source_commit: resolved,
        target_branch: target,
        backport_branch: branch,
        result_commit,
    })
}
pub fn merge_base_branch(
    options: &GitWorkflowOptions,
    runner: &dyn CommandRunner,
) -> Result<MergeResult, String> {
    let timeout = validate(&options.repository_path, options.timeout_ms)?;
    let base = ref_name(options.base_branch.as_deref(), "Base branch")?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &base],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["merge", "--no-edit", &base],
    )?;
    Ok(MergeResult {
        operation: "merge-base-branch",
        base_branch: base,
    })
}
pub fn push(
    options: &GitWorkflowOptions,
    runner: &dyn CommandRunner,
) -> Result<PushResult, String> {
    let timeout = validate(&options.repository_path, options.timeout_ms)?;
    let remote = ref_name(options.remote.as_deref(), "Remote")?;
    let branch = ref_name(options.branch.as_deref(), "Branch")?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["check-ref-format", "--branch", &branch],
    )?;
    run(
        runner,
        &options.repository_path,
        timeout,
        &["remote", "get-url", &remote],
    )?;
    // A failed push can mean the remote accepted the update but its response was lost.
    let push_result = run(
        runner,
        &options.repository_path,
        timeout,
        &["push", "--", &remote, &format!("HEAD:refs/heads/{branch}")],
    );
    Ok(match push_result {
        Ok(_) => PushResult {
            operation: "push",
            status: PushStatus::Succeeded,
            remote,
            branch,
            reason: None,
        },
        Err(reason) => PushResult {
            operation: "push",
            status: PushStatus::Uncertain,
            remote,
            branch,
            reason: Some(reason),
        },
    })
}

pub fn change_branch_system(options: &GitWorkflowOptions) -> Result<BranchResult, String> {
    change_branch(options, &SystemCommandRunner)
}
pub fn create_branch_system(options: &GitWorkflowOptions) -> Result<BranchResult, String> {
    create_branch(options, &SystemCommandRunner)
}
pub fn prepare_backport_system(options: &BackportOptions) -> Result<BackportResult, String> {
    prepare_backport(options, &SystemCommandRunner)
}
pub fn merge_base_branch_system(options: &GitWorkflowOptions) -> Result<MergeResult, String> {
    merge_base_branch(options, &SystemCommandRunner)
}
pub fn push_system(options: &GitWorkflowOptions) -> Result<PushResult, String> {
    push(options, &SystemCommandRunner)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};
    use std::cell::RefCell;
    use std::fs;
    use tempfile::tempdir;

    fn response(
        root: &Path,
        text: &str,
        exit_code: i32,
    ) -> Result<CommandOutput, CommandOutputError> {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let directory = root.join(format!(
            "command-{}",
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir(&directory).unwrap();
        let output_file = directory.join("output.log");
        fs::write(&output_file, text).unwrap();
        Ok(CommandOutput {
            exit_code,
            output_file,
            line_count: 0,
            tail: vec![],
            timed_out: false,
            launch_error_code: None,
        })
    }

    fn opts() -> GitWorkflowOptions {
        GitWorkflowOptions {
            repository_path: PathBuf::from("/repo"),
            branch: Some("main".into()),
            base_branch: None,
            remote: Some("origin".into()),
            timeout_ms: None,
        }
    }

    #[test]
    fn exact_sha_refusal_precedes_all_mutations() {
        let calls = RefCell::new(Vec::<Vec<String>>::new());
        let output_root = tempdir().unwrap();
        let runner = |options: &CommandOutputOptions| {
            calls.borrow_mut().push(options.args.clone());
            response(output_root.path(), "short-sha", 0)
        };
        let result = prepare_backport(
            &BackportOptions {
                repository_path: PathBuf::from("/repo"),
                source_commit: "main".into(),
                target_branch: "release/1.x".into(),
                backport_branch: "backport/x".into(),
                timeout_ms: None,
            },
            &runner,
        );
        assert!(result.unwrap_err().contains("exact full commit SHA"));
        let calls = calls.borrow();
        assert_eq!(calls.len(), 3);
        assert!(
            calls
                .iter()
                .all(|call| call.get(2).map(String::as_str) != Some("switch"))
        );
        assert!(
            calls
                .iter()
                .all(|call| call.get(2).map(String::as_str) != Some("cherry-pick"))
        );
    }

    #[test]
    fn failed_push_is_reported_as_ambiguous_not_as_rejected() {
        let push_calls = RefCell::new(0);
        let output_root = tempdir().unwrap();
        let runner = |options: &CommandOutputOptions| {
            let command = options.args.get(2).map(String::as_str).unwrap_or("");
            if command == "push" {
                *push_calls.borrow_mut() += 1;
                response(
                    output_root.path(),
                    "connection closed after remote update",
                    1,
                )
            } else {
                response(output_root.path(), "origin-url", 0)
            }
        };
        let result = push(&opts(), &runner).unwrap();
        assert_eq!(result.status, PushStatus::Uncertain);
        assert!(result.reason.unwrap().contains("connection closed"));
        assert_eq!(*push_calls.borrow(), 1);
    }

    #[test]
    fn branch_validation_refusal_does_not_switch() {
        let calls = RefCell::new(Vec::<Vec<String>>::new());
        let output_root = tempdir().unwrap();
        let runner = |options: &CommandOutputOptions| {
            calls.borrow_mut().push(options.args.clone());
            response(output_root.path(), "invalid ref", 1)
        };
        assert!(change_branch(&opts(), &runner).is_err());
        assert_eq!(calls.borrow().len(), 1);
        assert_eq!(calls.borrow()[0][2], "check-ref-format");
    }

    #[test]
    fn failing_git_diagnostics_redact_remote_passwords() {
        let output_root = tempdir().unwrap();
        let output = response(
            output_root.path(),
            "fatal: https://agent:private-token@example.test/repo.git failed",
            1,
        )
        .unwrap();
        let error = read_output(output).unwrap_err();
        assert!(!error.contains("private-token"));
        assert!(error.contains("[REDACTED]"));
    }
}
