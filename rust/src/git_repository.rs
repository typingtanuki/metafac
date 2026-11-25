//! Git repository checks and source-bound reviewed commits.

use crate::command_output::{CommandOutputOptions, run_logged_command};
use crate::source_snapshot::working_tree_fingerprint;
use std::fs;
use std::path::{Path, PathBuf};

const GIT_TIMEOUT_MS: u64 = 30_000;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

fn git(repository_path: &Path, args: &[String]) -> Result<String, String> {
    let repository_root = if repository_path.is_absolute() {
        repository_path.to_owned()
    } else {
        std::env::current_dir()
            .map_err(|error| error.to_string())?
            .join(repository_path)
    };
    let mut git_args = vec![
        "-C".to_owned(),
        repository_root.to_string_lossy().into_owned(),
    ];
    git_args.extend_from_slice(args);
    let result = run_logged_command(&CommandOutputOptions {
        file: "git".into(),
        args: git_args,
        cwd: repository_root,
        tail_lines: Some(0),
        timeout_ms: Some(GIT_TIMEOUT_MS),
        print_tail: false,
    })
    .map_err(|error| error.to_string())?;
    let output = match fs::metadata(&result.output_file) {
        Ok(metadata) if metadata.len() > MAX_OUTPUT_BYTES as u64 => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Git output exceeded the configured limit",
        )),
        Ok(_) => fs::read_to_string(&result.output_file),
        Err(error) => Err(error),
    };
    let _ = fs::remove_dir_all(result.output_file.parent().unwrap_or(&result.output_file));
    let output = output.map_err(|error| error.to_string())?;
    if result.exit_code != 0 {
        return Err(format!(
            "Git exited with status {}: {}",
            result.exit_code,
            output.trim()
        ));
    }
    Ok(output)
}

/// Checks whether the directory is a Git checkout and optionally requires a clean worktree.
pub fn check_git_repository(repository_path: &Path, require_clean: bool) -> Result<(), String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path was not provided.".into());
    }
    let root_args = vec!["rev-parse".to_owned(), "--show-toplevel".to_owned()];
    if let Err(error) = git(repository_path, &root_args) {
        return Err(format!(
            "Could not verify Git repository {}: {error}",
            repository_path.display()
        ));
    }
    if require_clean {
        let status_args = vec!["status".to_owned(), "--porcelain".to_owned()];
        let status = git(repository_path, &status_args).map_err(|error| {
            format!(
                "Could not verify Git repository {}: {error}",
                repository_path.display()
            )
        })?;
        if !status.trim().is_empty() {
            return Err(format!(
                "Repository has uncommitted changes: {}",
                repository_path.display()
            ));
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct ReviewedCommitOptions {
    pub repository_path: PathBuf,
    pub message: String,
    pub expected_source: Option<String>,
    pub previous_commit_id: Option<String>,
    pub paths: Option<Vec<String>>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewedCommitResult {
    pub commit_id: String,
    pub already_committed: bool,
}

fn commit_path_scopes(paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Err("Commit paths must contain at least one repository-relative path".into());
    }
    let mut normalized = Vec::with_capacity(paths.len());
    for path in paths {
        if path.is_empty() || path.contains('\0') {
            return Err("Commit paths must be non-empty repository-relative paths".into());
        }
        let slash_path = path.replace('\\', "/");
        let bytes = slash_path.as_bytes();
        let drive_absolute = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'/';
        if slash_path.starts_with('/') || drive_absolute {
            return Err(format!("Commit path must be repository-relative: {path}"));
        }
        let segments: Vec<&str> = slash_path.split('/').collect();
        if segments.contains(&"..") {
            return Err(format!("Commit path cannot escape the repository: {path}"));
        }
        let value = segments
            .into_iter()
            .filter(|segment| !segment.is_empty() && *segment != ".")
            .collect::<Vec<_>>()
            .join("/");
        normalized.push(if value.is_empty() { ".".into() } else { value });
    }
    let mut unique = normalized.clone();
    unique.sort();
    unique.dedup();
    if unique.len() != normalized.len() {
        return Err("Commit paths must not contain duplicates".into());
    }
    Ok(normalized)
}

fn is_within_commit_scope(file_path: &str, scopes: &[String]) -> bool {
    scopes.iter().any(|scope| {
        scope == "."
            || file_path == scope
            || file_path
                .strip_prefix(scope)
                .is_some_and(|suffix| suffix.starts_with('/'))
    })
}

/// Commits only source-bound reviewed changes, or recovers a prior commit after a clean retry.
pub fn commit_reviewed_changes(
    options: &ReviewedCommitOptions,
) -> Result<ReviewedCommitResult, String> {
    let repository_path = &options.repository_path;
    if let Some(previous_commit_id) = &options.previous_commit_id {
        let verify_args = vec![
            "cat-file".to_owned(),
            "-e".to_owned(),
            format!("{previous_commit_id}^{{commit}}"),
        ];
        git(repository_path, &verify_args)?;
        let status_args = vec!["status".to_owned(), "--porcelain".to_owned()];
        if !git(repository_path, &status_args)?.trim().is_empty() {
            return Err(format!(
                "Run already recorded commit {previous_commit_id}, but repository changes remain; inspect them before recovering"
            ));
        }
        return Ok(ReviewedCommitResult {
            commit_id: previous_commit_id.clone(),
            already_committed: true,
        });
    }

    let scopes = options
        .paths
        .as_deref()
        .map(commit_path_scopes)
        .transpose()?;
    let Some(expected_source) = options.expected_source.as_deref() else {
        return Err("Source changed since review or validation; repeat both reviews and project checks before committing".into());
    };
    if working_tree_fingerprint(repository_path).as_deref() != Ok(expected_source) {
        return Err("Source changed since review or validation; repeat both reviews and project checks before committing".into());
    }

    if let Some(scopes) = &scopes {
        let mut add_args = vec!["add".to_owned(), "-A".to_owned(), "--".to_owned()];
        add_args.extend(scopes.iter().map(|path| format!(":(literal){path}")));
        git(repository_path, &add_args)?;
        let staged_args = vec![
            "diff".to_owned(),
            "--cached".to_owned(),
            "--name-only".to_owned(),
            "--no-renames".to_owned(),
            "-z".to_owned(),
        ];
        let staged_paths = git(repository_path, &staged_args)?;
        let out_of_scope: Vec<&str> = staged_paths
            .split('\0')
            .filter(|path| !path.is_empty() && !is_within_commit_scope(path, scopes))
            .collect();
        if !out_of_scope.is_empty() {
            return Err(format!(
                "Staged changes exceed requested commit paths: {}",
                out_of_scope.join(", ")
            ));
        }
        if working_tree_fingerprint(repository_path).as_deref() != Ok(expected_source) {
            return Err("Source changed while staging; repeat both reviews and project checks before committing".into());
        }
    } else {
        let add_args = vec!["add".to_owned(), "-A".to_owned()];
        git(repository_path, &add_args)?;
        let tree_args = vec!["write-tree".to_owned()];
        let staged_tree = git(repository_path, &tree_args)?;
        let expected_tree = expected_source
            .rsplit_once(':')
            .map(|(_, tree)| tree)
            .unwrap_or_default();
        if staged_tree.trim() != expected_tree {
            return Err("Staged source no longer matches the reviewed and validated snapshot; no commit was created".into());
        }
    }

    let status_args = vec!["status".to_owned(), "--porcelain".to_owned()];
    if git(repository_path, &status_args)?.trim().is_empty() {
        return Err("Implementation produced no changes to commit".into());
    }
    git(
        repository_path,
        &[
            "commit".to_owned(),
            "-m".to_owned(),
            options.message.clone(),
        ],
    )?;
    let head_args = vec!["rev-parse".to_owned(), "HEAD".to_owned()];
    let commit_id = git(repository_path, &head_args)?.trim().to_owned();
    Ok(ReviewedCommitResult {
        commit_id,
        already_committed: false,
    })
}

#[cfg(test)]
mod tests {
    use super::{ReviewedCommitOptions, check_git_repository, commit_reviewed_changes};
    use crate::source_snapshot::working_tree_fingerprint;
    use std::fs;
    use std::path::Path;
    use std::process::Command;
    use tempfile::tempdir;

    fn git(repository: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .current_dir(repository)
            .output()
            .expect("git should be installed for repository tests");
        assert!(output.status.success(), "git command failed: {args:?}");
        String::from_utf8(output.stdout)
            .expect("git output is UTF-8")
            .trim()
            .to_owned()
    }

    fn repository() -> tempfile::TempDir {
        let directory = tempdir().expect("temporary repository");
        let root = directory.path();
        git(root, &["init", "-q"]);
        git(root, &["config", "user.name", "Metafac Test"]);
        git(root, &["config", "user.email", "metafac@example.test"]);
        fs::write(root.join("baseline.txt"), "baseline\n").expect("baseline file");
        git(root, &["add", "-A"]);
        git(root, &["commit", "-qm", "initialize"]);
        directory
    }

    fn options(
        root: &Path,
        expected_source: Option<String>,
        paths: Option<Vec<String>>,
    ) -> ReviewedCommitOptions {
        ReviewedCommitOptions {
            repository_path: root.to_owned(),
            message: "feat: reviewed change".into(),
            expected_source,
            previous_commit_id: None,
            paths,
        }
    }

    #[test]
    fn repository_check_reports_worktree_changes() {
        let directory = repository();
        check_git_repository(directory.path(), true).expect("clean checkout");
        fs::write(directory.path().join("change.txt"), "changed\n").expect("change file");
        let error = check_git_repository(directory.path(), true).expect_err("dirty checkout");
        assert!(error.contains("uncommitted changes"));
        check_git_repository(directory.path(), false)
            .expect("dirty checkout allowed when not required");
    }

    #[test]
    fn scoped_commit_does_not_commit_unrelated_worktree_changes() {
        let directory = repository();
        let root = directory.path();
        fs::write(root.join("feature file.txt"), "reviewed\n").expect("feature file");
        fs::write(root.join("unrelated.txt"), "leave out\n").expect("unrelated file");
        let expected_source = working_tree_fingerprint(root).expect("source fingerprint");
        let result = commit_reviewed_changes(&options(
            root,
            Some(expected_source),
            Some(vec!["feature file.txt".into()]),
        ))
        .expect("scoped commit");
        assert!(!result.already_committed);
        assert_eq!(
            git(root, &["show", "--pretty=format:", "--name-only", "HEAD"]),
            "feature file.txt"
        );
        assert!(git(root, &["status", "--porcelain"]).contains("?? unrelated.txt"));
    }

    #[test]
    fn scoped_commit_rejects_staged_changes_outside_scope() {
        let directory = repository();
        let root = directory.path();
        fs::write(root.join("selected.txt"), "selected\n").expect("selected file");
        fs::write(root.join("unrelated.txt"), "staged\n").expect("unrelated file");
        git(root, &["add", "unrelated.txt"]);
        let expected_source = working_tree_fingerprint(root).expect("source fingerprint");
        let error = commit_reviewed_changes(&options(
            root,
            Some(expected_source),
            Some(vec!["selected.txt".into()]),
        ))
        .expect_err("out-of-scope staged file must block commit");
        assert!(error.contains("Staged changes exceed requested commit paths: unrelated.txt"));
        assert!(!git(root, &["rev-parse", "HEAD"]).is_empty());
    }

    #[test]
    fn full_commit_and_clean_retry_recovery_preserve_source_boundary() {
        let directory = repository();
        let root = directory.path();
        fs::write(root.join("change.txt"), "reviewed\n").expect("change file");
        let expected_source = working_tree_fingerprint(root).expect("source fingerprint");
        let committed =
            commit_reviewed_changes(&options(root, Some(expected_source), None)).expect("commit");
        let recovered = commit_reviewed_changes(&ReviewedCommitOptions {
            repository_path: root.to_owned(),
            message: "ignored on recovery".into(),
            expected_source: None,
            previous_commit_id: Some(committed.commit_id.clone()),
            paths: None,
        })
        .expect("clean retry recovery");
        assert_eq!(recovered.commit_id, committed.commit_id);
        assert!(recovered.already_committed);

        fs::write(root.join("later.txt"), "new change\n").expect("later change");
        let error = commit_reviewed_changes(&ReviewedCommitOptions {
            repository_path: root.to_owned(),
            message: "ignored on recovery".into(),
            expected_source: None,
            previous_commit_id: Some(committed.commit_id),
            paths: None,
        })
        .expect_err("recovery with changes must stop");
        assert!(error.contains("repository changes remain"));
    }

    #[test]
    fn rejects_stale_source_and_unsafe_commit_scopes() {
        let directory = repository();
        let root = directory.path();
        fs::write(root.join("change.txt"), "reviewed\n").expect("change file");
        assert!(
            commit_reviewed_changes(&options(root, Some("stale".into()), None))
                .expect_err("stale review must stop")
                .contains("Source changed since review")
        );
        let expected_source = working_tree_fingerprint(root).expect("source fingerprint");
        for path in ["../outside", "/absolute/path", "C:\\outside"] {
            assert!(
                commit_reviewed_changes(&options(
                    root,
                    Some(expected_source.clone()),
                    Some(vec![path.into()]),
                ))
                .is_err(),
                "unsafe path was accepted: {path}"
            );
        }
    }
}
