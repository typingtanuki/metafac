//! Reproduces an authored bug probe while binding the result to source and probe snapshots.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use crate::source_snapshot::working_tree_fingerprint;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 60_000;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 300_000;

#[derive(Clone, Debug)]
pub struct BugReproductionOptions {
    pub repository_path: PathBuf,
    pub probe_path: PathBuf,
    pub executable: String,
    pub args: Vec<String>,
    pub expected_failure: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BugReproductionOutcome {
    Reproduced,
    NotReproduced,
    Blocked,
    Invalidated,
}

impl BugReproductionOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reproduced => "reproduced",
            Self::NotReproduced => "not-reproduced",
            Self::Blocked => "blocked",
            Self::Invalidated => "invalidated",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BugReproductionResult {
    pub outcome: BugReproductionOutcome,
    pub probe_path: String,
    pub probe_sha256: String,
    pub source_fingerprint: String,
    pub source_stable: bool,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
    pub summary: String,
    pub requires_review: bool,
}

/// Runs a bug probe without a shell and verifies both the failure signature and snapshots.
pub fn run_bug_reproduction<R: CommandRunner>(
    options: &BugReproductionOptions,
    runner: &R,
) -> Result<BugReproductionResult, String> {
    let timeout_ms = timeout_ms(options.timeout_ms)?;
    if options.executable.trim().is_empty() {
        return Err("Bug reproduction executable is required".into());
    }
    let signature_length = options.expected_failure.encode_utf16().count();
    if !(1..=500).contains(&signature_length) {
        return Err("Expected failure signature must contain 1 to 500 UTF-16 code units".into());
    }

    let root = fs::canonicalize(&options.repository_path)
        .map_err(|_| "Bug reproduction repository path could not be resolved".to_owned())?;
    if !root.is_dir() {
        return Err("Bug reproduction repository path must be a directory".into());
    }
    let probe = resolve_probe(&root, &options.probe_path)?;
    let canonical_probe_path = probe
        .strip_prefix(&root)
        .map_err(|_| "Bug reproduction probe path must remain inside the repository".to_owned())?
        .to_path_buf();
    let probe_bytes =
        fs::read(&probe).map_err(|_| "Bug reproduction probe could not be read".to_owned())?;
    let probe_sha256 = digest(&probe_bytes);
    let source_fingerprint = working_tree_fingerprint(&root)?;

    let command_result = runner.run(&CommandOutputOptions {
        file: PathBuf::from(&options.executable),
        args: options.args.clone(),
        cwd: root.clone(),
        tail_lines: Some(30),
        timeout_ms: Some(timeout_ms),
        print_tail: false,
    });

    let mut exit_code = None;
    let mut timed_out = false;
    let mut output_file = None;
    let mut line_count = None;
    let mut signature_matched = false;
    let mut was_blocked = false;
    match command_result {
        Ok(output) => {
            exit_code = Some(output.exit_code);
            timed_out = output.timed_out;
            output_file = Some(output.output_file.clone());
            line_count = Some(output.line_count);
            if output.launch_error_code.is_some() {
                was_blocked = true;
            } else {
                signature_matched = output
                    .tail
                    .iter()
                    .any(|line| line.contains(&options.expected_failure));
            }
        }
        Err(_) => was_blocked = true,
    }

    let source_stable = working_tree_fingerprint(&root)
        .map(|after| after == source_fingerprint)
        .unwrap_or(false);
    let probe_stable = resolve_probe(&root, &options.probe_path)
        .ok()
        .and_then(|after_path| {
            let after_relative = after_path.strip_prefix(&root).ok()?;
            if after_relative != canonical_probe_path {
                return None;
            }
            fs::read(after_path).ok()
        })
        .is_some_and(|after| digest(&after) == probe_sha256);
    let outcome = if !source_stable || !probe_stable {
        BugReproductionOutcome::Invalidated
    } else if timed_out || was_blocked {
        BugReproductionOutcome::Blocked
    } else if exit_code.is_some_and(|code| code != 0) && signature_matched {
        BugReproductionOutcome::Reproduced
    } else {
        BugReproductionOutcome::NotReproduced
    };
    let summary = match outcome {
        BugReproductionOutcome::Reproduced => {
            "The probe exited unsuccessfully and produced the expected failure signature."
        }
        BugReproductionOutcome::NotReproduced => {
            "The probe did not produce the expected failure signature with a nonzero exit."
        }
        BugReproductionOutcome::Blocked => {
            "The probe could not be completed because it timed out or could not be launched."
        }
        BugReproductionOutcome::Invalidated => {
            "The source tree or probe changed while the reproduction was running."
        }
    };
    Ok(BugReproductionResult {
        outcome,
        probe_path: canonical_probe_path.to_string_lossy().into_owned(),
        probe_sha256,
        source_fingerprint,
        source_stable,
        exit_code,
        timed_out,
        output_file,
        line_count,
        summary: summary.into(),
        requires_review: outcome != BugReproductionOutcome::Reproduced,
    })
}

/// Runs a bug reproduction with the host shell-free command runner.
pub fn run_bug_reproduction_system(
    options: &BugReproductionOptions,
) -> Result<BugReproductionResult, String> {
    run_bug_reproduction(options, &SystemCommandRunner)
}

fn timeout_ms(timeout: Option<u64>) -> Result<u64, String> {
    let timeout = timeout.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(MIN_TIMEOUT_MS..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err("Bug reproduction timeout must be between 1 and 300 seconds".into());
    }
    Ok(timeout)
}

fn resolve_probe(root: &Path, relative_path: &Path) -> Result<PathBuf, String> {
    if relative_path.as_os_str().is_empty()
        || relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(
            "Bug reproduction probe path must be a nonempty repository-relative path without '..'"
                .into(),
        );
    }
    let candidate = root.join(relative_path);
    let canonical = fs::canonicalize(&candidate)
        .map_err(|_| "Bug reproduction probe path could not be resolved".to_owned())?;
    if !canonical.starts_with(root) {
        return Err("Bug reproduction probe path must remain inside the repository".into());
    }
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "Bug reproduction probe could not be inspected".to_owned())?;
    if !metadata.is_file() {
        return Err("Bug reproduction probe must be a regular file".into());
    }
    Ok(canonical)
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};
    use std::process::Command;
    use tempfile::{TempDir, tempdir};

    fn repository() -> TempDir {
        let directory = tempdir().expect("temporary repository");
        for args in [
            &["init", "-q"][..],
            &["config", "user.name", "Metafac Test"][..],
            &["config", "user.email", "metafac@example.test"][..],
        ] {
            let status = Command::new("git")
                .args(args)
                .current_dir(directory.path())
                .status()
                .expect("git should be installed for repository tests");
            assert!(status.success(), "git setup failed: {args:?}");
        }
        fs::write(directory.path().join("tracked.txt"), "baseline\n").expect("tracked file");
        let status = Command::new("git")
            .args(["add", "-A"])
            .current_dir(directory.path())
            .status()
            .expect("git add");
        assert!(status.success());
        let status = Command::new("git")
            .args(["commit", "-qm", "initial"])
            .current_dir(directory.path())
            .status()
            .expect("git commit");
        assert!(status.success());
        fs::write(directory.path().join("probe.txt"), "probe\n").expect("probe");
        let status = Command::new("git")
            .args(["add", "-A"])
            .current_dir(directory.path())
            .status()
            .expect("git add probe");
        assert!(status.success());
        let status = Command::new("git")
            .args(["commit", "-qm", "probe"])
            .current_dir(directory.path())
            .status()
            .expect("git commit probe");
        assert!(status.success());
        directory
    }

    fn options(root: &Path) -> BugReproductionOptions {
        BugReproductionOptions {
            repository_path: root.to_owned(),
            probe_path: "probe.txt".into(),
            executable: "test-command".into(),
            args: vec!["literal argument".into(), "--flag".into()],
            expected_failure: "known failure".into(),
            timeout_ms: None,
        }
    }

    fn output(root: &Path, exit_code: i32, timed_out: bool) -> CommandOutput {
        let output_file = root.join(".git").join("captured.log");
        fs::write(&output_file, "diagnostic: known failure\n").expect("output log");
        CommandOutput {
            exit_code,
            output_file,
            line_count: 1,
            tail: vec!["diagnostic: known failure".into()],
            timed_out,
            launch_error_code: None,
        }
    }

    #[test]
    fn recognizes_expected_nonzero_failure_and_preserves_output_reference() {
        let repo = repository();
        let expected_args = vec!["literal argument".to_owned(), "--flag".to_owned()];
        let mut opts = options(repo.path());
        opts.probe_path = "./probe.txt".into();
        let result = run_bug_reproduction(&opts, &|command: &CommandOutputOptions| {
            assert_eq!(command.args, expected_args);
            assert_eq!(command.cwd, fs::canonicalize(repo.path()).unwrap());
            assert_eq!(command.timeout_ms, Some(DEFAULT_TIMEOUT_MS));
            Ok(output(repo.path(), 3, false))
        })
        .expect("run reproduction");
        assert_eq!(result.outcome, BugReproductionOutcome::Reproduced);
        assert_eq!(result.probe_path, "probe.txt");
        assert_eq!(result.outcome, BugReproductionOutcome::Reproduced);
        assert!(!result.requires_review);
        assert_eq!(result.line_count, Some(1));
        assert!(result.output_file.unwrap().ends_with("captured.log"));
    }

    #[test]
    fn passing_or_nonmatching_output_does_not_reproduce() {
        let repo = repository();
        let mut opts = options(repo.path());
        let passing = run_bug_reproduction(&opts, &|_: &CommandOutputOptions| {
            Ok(output(repo.path(), 0, false))
        })
        .unwrap();
        assert_eq!(passing.outcome, BugReproductionOutcome::NotReproduced);
        assert!(passing.requires_review);

        opts.expected_failure = "not present".into();
        let mismatch = run_bug_reproduction(&opts, &|_: &CommandOutputOptions| {
            Ok(output(repo.path(), 1, false))
        })
        .unwrap();
        assert_eq!(mismatch.outcome, BugReproductionOutcome::NotReproduced);
    }

    #[test]
    fn timeout_and_launch_errors_are_blocked_without_leaking_diagnostics() {
        let repo = repository();
        let timeout = run_bug_reproduction(&options(repo.path()), &|_: &CommandOutputOptions| {
            let mut result = output(repo.path(), -1, true);
            result.launch_error_code = Some("private-launch-detail".into());
            Ok(result)
        })
        .unwrap();
        assert_eq!(timeout.outcome, BugReproductionOutcome::Blocked);
        assert!(!timeout.summary.contains("private-launch-detail"));

        let launch = run_bug_reproduction(&options(repo.path()), &|_: &CommandOutputOptions| {
            let mut result = output(repo.path(), -1, false);
            result.launch_error_code = Some("private-launch-detail".into());
            Ok(result)
        })
        .unwrap();
        assert_eq!(launch.outcome, BugReproductionOutcome::Blocked);
        assert!(!launch.summary.contains("private-launch-detail"));

        let runner_error =
            run_bug_reproduction(&options(repo.path()), &|_: &CommandOutputOptions| {
                Err(CommandOutputError("private runner diagnostic".into()))
            })
            .unwrap();
        assert_eq!(runner_error.outcome, BugReproductionOutcome::Blocked);
        assert!(!runner_error.summary.contains("private runner diagnostic"));
    }

    #[test]
    fn rejects_traversal_absolute_and_symlink_escape_paths() {
        let repo = repository();
        let mut opts = options(repo.path());
        opts.probe_path = PathBuf::new();
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());
        opts.probe_path = "../outside".into();
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());
        opts.probe_path = repo.path().join("probe.txt");
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());

        let outside = tempdir().unwrap();
        let outside_probe = outside.path().join("external.txt");
        fs::write(&outside_probe, "outside").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_probe, repo.path().join("escape.txt")).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&outside_probe, repo.path().join("escape.txt")).unwrap();
        opts.probe_path = "escape.txt".into();
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());
    }

    #[test]
    fn source_or_probe_mutation_invalidates_reproduction() {
        let repo = repository();
        let source_change =
            run_bug_reproduction(&options(repo.path()), &|_: &CommandOutputOptions| {
                fs::write(repo.path().join("source-change.txt"), "changed").unwrap();
                Ok(output(repo.path(), 1, false))
            })
            .unwrap();
        assert_eq!(source_change.outcome, BugReproductionOutcome::Invalidated);
        assert!(!source_change.source_stable);

        let repo = repository();
        let probe_change =
            run_bug_reproduction(&options(repo.path()), &|_: &CommandOutputOptions| {
                fs::write(repo.path().join("probe.txt"), "changed probe").unwrap();
                Ok(output(repo.path(), 1, false))
            })
            .unwrap();
        assert_eq!(probe_change.outcome, BugReproductionOutcome::Invalidated);
        assert!(!probe_change.source_stable);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn retargeting_probe_symlink_invalidates_the_snapshot() {
        let repo = repository();
        let git_dir = repo.path().join(".git");
        fs::write(git_dir.join("probe-one"), "first").unwrap();
        fs::write(git_dir.join("probe-two"), "second").unwrap();
        let link = git_dir.join("probe-link");
        #[cfg(unix)]
        std::os::unix::fs::symlink("probe-one", &link).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file("probe-one", &link).unwrap();
        let mut opts = options(repo.path());
        opts.probe_path = ".git/probe-link".into();

        let result = run_bug_reproduction(&opts, &|_: &CommandOutputOptions| {
            fs::remove_file(&link).unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink("probe-two", &link).unwrap();
            #[cfg(windows)]
            std::os::windows::fs::symlink_file("probe-two", &link).unwrap();
            Ok(output(repo.path(), 1, false))
        })
        .unwrap();

        assert_eq!(result.outcome, BugReproductionOutcome::Invalidated);
        assert!(result.source_stable);
    }

    #[test]
    fn validates_nonblank_executable_and_bounded_signature() {
        let repo = repository();
        let mut opts = options(repo.path());
        opts.executable = " \t".into();
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());
        opts.executable = "tool".into();
        opts.expected_failure = "x".repeat(501);
        assert!(run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err());
        opts.expected_failure = "x".repeat(500);
        assert!(
            run_bug_reproduction(&opts, &|_: &CommandOutputOptions| {
                Ok(output(repo.path(), 1, false))
            })
            .is_ok()
        );
    }

    #[test]
    fn rejects_timeouts_outside_the_inclusive_bounds_before_invoking_runner() {
        let repo = repository();
        let mut opts = options(repo.path());
        for timeout in [Some(0), Some(999), Some(300_001)] {
            opts.timeout_ms = timeout;
            assert!(
                run_bug_reproduction(&opts, &|_: &CommandOutputOptions| unreachable!()).is_err()
            );
        }
        for timeout in [Some(1_000), Some(300_000)] {
            opts.timeout_ms = timeout;
            let result = run_bug_reproduction(&opts, &|command: &CommandOutputOptions| {
                assert_eq!(command.timeout_ms, timeout);
                Ok(output(repo.path(), 0, false))
            });
            assert!(result.is_ok());
        }
    }
}
