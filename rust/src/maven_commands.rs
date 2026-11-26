//! Explicit Maven lifecycle commands with wrapper selection and bounded command output.

use crate::process_diagnostics::process_diagnostics;

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use std::path::{Path, PathBuf};

pub const MAX_MAVEN_TIMEOUT_MS: u64 = 300_000;
const DEFAULT_MAVEN_TIMEOUT_MS: u64 = MAX_MAVEN_TIMEOUT_MS;
const TAIL_LINES: usize = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MavenOperation {
    Build,
    Test,
    Verify,
    Package,
}

impl MavenOperation {
    fn name(self) -> &'static str {
        match self {
            Self::Build => "build",
            Self::Test => "test",
            Self::Verify => "verify",
            Self::Package => "package",
        }
    }

    fn goal(self) -> &'static str {
        match self {
            Self::Build => "compile",
            Self::Test => "test",
            Self::Verify => "verify",
            Self::Package => "package",
        }
    }
}

#[derive(Clone, Debug)]
pub struct MavenCommandOptions {
    pub project_path: PathBuf,
    pub operation: MavenOperation,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MavenCommand {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub goal: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MavenCommandResult {
    pub operation: MavenOperation,
    pub goal: String,
    pub file: PathBuf,
    pub args: Vec<String>,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn absolute(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("Maven project path is required".into());
    }
    if path.is_absolute() {
        Ok(path.to_owned())
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| format!("Could not resolve Maven project path: {error}"))
    }
}

fn command_for(operation: MavenOperation, root: &Path) -> MavenCommand {
    let goal = operation.goal().to_owned();
    #[cfg(windows)]
    {
        let wrapper = root.join("mvnw.cmd").exists();
        let script = if wrapper { "mvnw.cmd" } else { "mvn.cmd" };
        let file = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        MavenCommand {
            file: PathBuf::from(file),
            args: vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{script} --batch-mode {goal}\""),
            ],
            goal,
        }
    }
    #[cfg(not(windows))]
    {
        let wrapper = root.join("mvnw").exists();
        MavenCommand {
            file: PathBuf::from(if wrapper { "./mvnw" } else { "mvn" }),
            args: vec!["--batch-mode".into(), goal.clone()],
            goal,
        }
    }
}

/// Selects the platform wrapper when present, otherwise the system Maven executable.
pub fn create_maven_command(
    operation: MavenOperation,
    project_path: &Path,
) -> Result<MavenCommand, String> {
    let root = absolute(project_path)?;
    Ok(command_for(operation, &root))
}

fn output_reference(output: &CommandOutput) -> String {
    if output.output_file.as_os_str().is_empty() {
        String::new()
    } else {
        format!(
            "\nFull output: {} ({} lines)",
            output.output_file.display(),
            output.line_count
        )
    }
}

fn diagnostics(output: &CommandOutput) -> String {
    process_diagnostics(None, None, Some(&output.tail))
}
/// Runs one selected Maven lifecycle goal through an injectable command boundary.
pub fn run_maven_command(
    options: &MavenCommandOptions,
    runner: &dyn CommandRunner,
) -> Result<MavenCommandResult, String> {
    let root = absolute(&options.project_path)?;
    let timeout_ms = options.timeout_ms.unwrap_or(DEFAULT_MAVEN_TIMEOUT_MS);
    if !(1_000..=MAX_MAVEN_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Maven command timeout must be between 1000 and {MAX_MAVEN_TIMEOUT_MS} milliseconds"
        ));
    }
    let command = command_for(options.operation, &root);
    let output = runner
        .run(&CommandOutputOptions {
            file: command.file.clone(),
            args: command.args.clone(),
            cwd: root,
            tail_lines: Some(TAIL_LINES),
            timeout_ms: Some(timeout_ms),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    if output.timed_out {
        return Err(format!(
            "Maven {} timed out after {timeout_ms} ms{}",
            options.operation.name(),
            output_reference(&output)
        ));
    }
    if output.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "{} is not installed{}",
            command.file.display(),
            output_reference(&output)
        ));
    }
    let passed = output.exit_code == 0;
    let summary = if passed {
        format!("Maven {} passed{}", command.goal, output_reference(&output))
    } else {
        format!(
            "Maven {} failed (exit {}){}{}",
            command.goal,
            output.exit_code,
            diagnostics(&output),
            output_reference(&output)
        )
    };
    let has_output_file = !output.output_file.as_os_str().is_empty();
    Ok(MavenCommandResult {
        operation: options.operation,
        goal: command.goal,
        file: command.file,
        args: command.args,
        passed,
        exit_code: output.exit_code,
        summary,
        output_file: has_output_file.then_some(output.output_file),
        line_count: has_output_file.then_some(output.line_count),
    })
}

pub fn run_maven_command_with_system_runner(
    options: &MavenCommandOptions,
) -> Result<MavenCommandResult, String> {
    run_maven_command(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::{MavenCommandOptions, MavenOperation, create_maven_command, run_maven_command};
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::fs;
    use tempfile::tempdir;

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/maven.log".into(),
            line_count: 3,
            tail: if exit_code == 0 {
                vec![]
            } else {
                vec!["BUILD FAILURE: test assertion".into()]
            },
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn wrapper_and_goal_selection_match_explicit_lifecycle_operations() {
        let project = tempdir().expect("project");
        fs::write(project.path().join("mvnw"), "wrapper").expect("wrapper");
        fs::write(project.path().join("mvnw.cmd"), "wrapper").expect("Windows wrapper");
        for (operation, goal) in [
            (MavenOperation::Build, "compile"),
            (MavenOperation::Test, "test"),
            (MavenOperation::Verify, "verify"),
            (MavenOperation::Package, "package"),
        ] {
            let command = create_maven_command(operation, project.path()).expect("command");
            #[cfg(not(windows))]
            assert_eq!(
                command,
                super::MavenCommand {
                    file: "./mvnw".into(),
                    args: vec!["--batch-mode".into(), goal.into()],
                    goal: goal.into()
                }
            );
            #[cfg(windows)]
            {
                assert_eq!(&command.args[..3], ["/d", "/s", "/c"]);
                assert_eq!(command.args[3], format!("\"mvnw.cmd --batch-mode {goal}\""));
            }
        }
    }

    #[test]
    fn uses_bounded_runner_and_returns_failure_details() {
        let project = tempdir().expect("project");
        let result = run_maven_command(
            &MavenCommandOptions {
                project_path: project.path().into(),
                operation: MavenOperation::Verify,
                timeout_ms: None,
            },
            &|command: &CommandOutputOptions| {
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, Some(300_000));
                assert_eq!(command.tail_lines, Some(30));
                assert!(!command.print_tail);
                Ok(output(1))
            },
        )
        .expect("Maven result");
        assert!(!result.passed);
        assert!(result.summary.contains("BUILD FAILURE: test assertion"));
    }

    #[test]
    fn rejects_timeout_before_execution_and_classifies_timeouts() {
        let project = tempdir().expect("project");
        let error = run_maven_command(
            &MavenCommandOptions {
                project_path: project.path().into(),
                operation: MavenOperation::Test,
                timeout_ms: Some(301_000),
            },
            &|_: &CommandOutputOptions| panic!("invalid input must not invoke runner"),
        )
        .expect_err("invalid timeout");
        assert!(error.contains("timeout must be between"));
        let error = run_maven_command(
            &MavenCommandOptions {
                project_path: project.path().into(),
                operation: MavenOperation::Test,
                timeout_ms: Some(1_000),
            },
            &|_: &CommandOutputOptions| {
                let mut result = output(124);
                result.timed_out = true;
                Ok(result)
            },
        )
        .expect_err("timed out");
        assert!(error.contains("Maven test timed out"));
    }
}
