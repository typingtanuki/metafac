//! Runs the Gradle test task with platform-specific wrapper selection.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct GradleTestOptions {
    pub project_path: PathBuf,
    pub tail_lines: Option<usize>,
}

fn absolute(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("Gradle project path is required".into());
    }
    if path.is_absolute() {
        Ok(path.to_owned())
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| format!("Could not resolve Gradle project path: {error}"))
    }
}

fn command(root: &Path) -> (PathBuf, Vec<String>) {
    #[cfg(windows)]
    {
        let use_wrapper = root.join("gradlew.bat").exists();
        let file = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        let script = if use_wrapper {
            "gradlew.bat"
        } else {
            "gradle.bat"
        };
        (
            PathBuf::from(file),
            vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{script} test\""),
            ],
        )
    }
    #[cfg(not(windows))]
    {
        if root.join("gradlew").exists() {
            (PathBuf::from("./gradlew"), vec!["test".into()])
        } else {
            (PathBuf::from("gradle"), vec!["test".into()])
        }
    }
}

/// Runs the Gradle `test` task without shell interpretation on Unix-like hosts.
pub fn run_gradle_tests(
    options: &GradleTestOptions,
    runner: &dyn CommandRunner,
) -> Result<CommandOutput, String> {
    let root = absolute(&options.project_path)?;
    let (file, args) = command(&root);
    runner
        .run(&CommandOutputOptions {
            file,
            args,
            cwd: root,
            tail_lines: options.tail_lines,
            timeout_ms: None,
            print_tail: true,
        })
        .map_err(|error| error.to_string())
}

pub fn run_gradle_tests_with_system_runner(
    options: &GradleTestOptions,
) -> Result<CommandOutput, String> {
    run_gradle_tests(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::{GradleTestOptions, run_gradle_tests};
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::fs;
    #[cfg(not(windows))]
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn output() -> CommandOutput {
        CommandOutput {
            exit_code: 0,
            output_file: "/tmp/gradle-tests.log".into(),
            line_count: 1,
            tail: vec![],
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn selects_wrapper_and_forwards_tail_limit() {
        let project = tempdir().expect("project");
        #[cfg(not(windows))]
        fs::write(project.path().join("gradlew"), "wrapper").expect("wrapper");
        #[cfg(windows)]
        fs::write(project.path().join("gradlew.bat"), "wrapper").expect("wrapper");
        let result = run_gradle_tests(
            &GradleTestOptions {
                project_path: project.path().into(),
                tail_lines: Some(7),
            },
            &|command: &CommandOutputOptions| {
                #[cfg(not(windows))]
                {
                    assert_eq!(command.file, PathBuf::from("./gradlew"));
                    assert_eq!(command.args, ["test"]);
                }
                #[cfg(windows)]
                {
                    assert_eq!(
                        command.args.last().expect("cmd argument"),
                        "\"gradlew.bat test\""
                    );
                }
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.tail_lines, Some(7));
                Ok(output())
            },
        )
        .expect("Gradle result");
        assert_eq!(result.exit_code, 0);
    }

    #[test]
    fn rejects_missing_project_path_before_runner() {
        let error = run_gradle_tests(
            &GradleTestOptions {
                project_path: "  ".into(),
                tail_lines: None,
            },
            &|_: &CommandOutputOptions| panic!("invalid input must not invoke runner"),
        )
        .expect_err("empty path");
        assert!(error.contains("project path is required"));
    }
}
