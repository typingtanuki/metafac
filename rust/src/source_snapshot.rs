//! Source fingerprints that include stageable working-tree changes without touching the real index.

use crate::command_output::{CommandOutputOptions, run_logged_command_with_env};
use std::ffi::OsString;
use std::fs;
use std::path::Path;
use tempfile::Builder;

const GIT_TIMEOUT_MS: u64 = 60_000;

fn run_git(repository_path: &Path, index_path: &Path, args: &[&str]) -> Result<String, String> {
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
    git_args.extend(args.iter().map(|argument| (*argument).to_owned()));
    let environment = vec![(
        OsString::from("GIT_INDEX_FILE"),
        index_path.as_os_str().to_owned(),
    )];
    let result = run_logged_command_with_env(
        &CommandOutputOptions {
            file: "git".into(),
            args: git_args,
            cwd: repository_root,
            tail_lines: Some(0),
            timeout_ms: Some(GIT_TIMEOUT_MS),
            print_tail: false,
        },
        &environment,
    )
    .map_err(|error| error.to_string())?;
    let output = fs::read_to_string(&result.output_file).map_err(|error| error.to_string());
    let _ = fs::remove_dir_all(result.output_file.parent().unwrap_or(&result.output_file));
    let output = output?;
    if result.exit_code != 0 {
        return Err(output);
    }
    Ok(output.trim().to_owned())
}

/// Returns `HEAD:tree` for the committed head and all Git-stageable working-tree content.
///
/// Git runs with a temporary index, preserving the caller's real index and staging state.
pub fn working_tree_fingerprint(repository_path: &Path) -> Result<String, String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required to fingerprint source".into());
    }
    let temporary_directory = Builder::new()
        .prefix("metafac-source-index-")
        .tempdir()
        .map_err(|_| "Could not fingerprint the target repository source tree".to_owned())?;
    let index_path = temporary_directory.path().join("index");
    let result: Result<String, String> = (|| {
        let head = run_git(
            repository_path,
            &index_path,
            &["rev-parse", "--verify", "HEAD"],
        )?;
        run_git(repository_path, &index_path, &["read-tree", &head])?;
        run_git(repository_path, &index_path, &["add", "-A"])?;
        let tree = run_git(repository_path, &index_path, &["write-tree"])?;
        Ok(format!("{head}:{tree}"))
    })();
    result.map_err(|_| "Could not fingerprint the target repository source tree".to_owned())
}

#[cfg(test)]
mod tests {
    use super::working_tree_fingerprint;
    use std::fs;
    use std::path::Path;
    use std::process::Command;
    use tempfile::tempdir;

    fn git(repository: &std::path::Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(repository)
            .status()
            .expect("git should be installed for repository tests");
        assert!(status.success(), "git command failed: {args:?}");
    }

    fn repository() -> tempfile::TempDir {
        let directory = tempdir().expect("temporary repository");
        git(directory.path(), &["init", "-q"]);
        git(directory.path(), &["config", "user.name", "Metafac Test"]);
        git(
            directory.path(),
            &["config", "user.email", "metafac@example.test"],
        );
        fs::write(directory.path().join(".gitignore"), "ignored.txt\n").expect("gitignore");
        fs::write(directory.path().join("tracked.txt"), "baseline\n").expect("tracked file");
        git(directory.path(), &["add", "-A"]);
        git(directory.path(), &["commit", "-qm", "initial"]);
        directory
    }

    #[test]
    fn fingerprints_stageable_changes_while_preserving_the_real_index() {
        let directory = repository();
        let root = directory.path();
        let before_status = Command::new("git")
            .args(["status", "--porcelain"])
            .current_dir(root)
            .output()
            .expect("git status")
            .stdout;
        let first = working_tree_fingerprint(root).expect("fingerprint");
        assert_eq!(
            working_tree_fingerprint(root).expect("stable fingerprint"),
            first
        );

        fs::write(root.join("untracked.txt"), "untracked but stageable\n").expect("untracked file");
        let changed = working_tree_fingerprint(root).expect("changed fingerprint");
        assert_ne!(changed, first);
        fs::write(root.join("ignored.txt"), "ignored\n").expect("ignored file");
        assert_eq!(
            working_tree_fingerprint(root).expect("ignored file fingerprint"),
            changed
        );
        fs::remove_file(root.join("untracked.txt")).expect("remove untracked file");
        assert_eq!(
            working_tree_fingerprint(root).expect("baseline fingerprint"),
            first
        );
        assert_eq!(
            Command::new("git")
                .args(["status", "--porcelain"])
                .current_dir(root)
                .output()
                .expect("git status")
                .stdout,
            before_status
        );
    }

    #[test]
    fn rejects_an_uncommitted_repository() {
        let directory = tempdir().expect("temporary directory");
        assert_eq!(
            working_tree_fingerprint(directory.path()).expect_err("missing HEAD is an error"),
            "Could not fingerprint the target repository source tree"
        );
    }

    #[test]
    fn rejects_an_empty_repository_path() {
        assert_eq!(
            working_tree_fingerprint(Path::new("")).expect_err("empty repository path is invalid"),
            "Repository path is required to fingerprint source"
        );
    }
}
