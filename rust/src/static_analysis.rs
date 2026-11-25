//! Explicit static-analysis command execution.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use std::path::PathBuf;

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Debug)]
pub struct StaticAnalysisCommand {
    pub name: String,
    pub file: PathBuf,
    pub args: Vec<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaticAnalysisResult {
    pub tool: String,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn output_reference(result: &CommandOutput) -> String {
    full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    )
}

/// Runs a caller-selected analyzer without a shell.
pub fn run_static_analysis(
    repository_path: &std::path::Path,
    command: &StaticAnalysisCommand,
) -> Result<StaticAnalysisResult, String> {
    run_static_analysis_with(repository_path, command, &SystemCommandRunner)
}

/// Runs a caller-selected analyzer through an injectable command boundary.
pub fn run_static_analysis_with(
    repository_path: &std::path::Path,
    command: &StaticAnalysisCommand,
    runner: &dyn CommandRunner,
) -> Result<StaticAnalysisResult, String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    if command.name.trim().is_empty()
        || command.file.as_os_str().is_empty()
        || command.file.to_string_lossy().trim().is_empty()
    {
        return Err("Static analysis name and executable are required".into());
    }
    if command.args.len() > 64 || command.args.iter().any(|argument| argument.is_empty()) {
        return Err(
            "Static analysis arguments must be an array of at most 64 non-empty strings".into(),
        );
    }
    let timeout_ms = command.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Static analysis timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    let invocation = CommandOutputOptions {
        file: command.file.clone(),
        args: command.args.clone(),
        cwd: repository_path.to_owned(),
        tail_lines: Some(TAIL_LINES),
        timeout_ms: Some(timeout_ms),
        print_tail: false,
    };
    let result = runner.run(&invocation).map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err(format!(
            "Static analysis timed out{}",
            output_reference(&result)
        ));
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "{} is not installed{}",
            command.file.display(),
            output_reference(&result)
        ));
    }
    let passed = result.exit_code == 0;
    let summary = if passed {
        format!("{} passed{}", command.name, output_reference(&result))
    } else {
        format!(
            "{} failed (exit {}){}{}",
            command.name,
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail)),
            output_reference(&result)
        )
    };
    Ok(StaticAnalysisResult {
        tool: command.name.clone(),
        passed,
        exit_code: result.exit_code,
        summary,
        output_file: Some(result.output_file),
        line_count: Some(result.line_count),
    })
}

#[cfg(test)]
mod tests {
    use super::{StaticAnalysisCommand, StaticAnalysisResult, run_static_analysis_with};
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn output(exit_code: i32, tail: Vec<String>) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/analyzer.log".into(),
            line_count: tail.len(),
            tail,
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn invokes_explicit_analyzer_without_a_shell_and_records_results() {
        let project = tempdir().expect("project directory");
        let result = run_static_analysis_with(
            project.path(),
            &StaticAnalysisCommand {
                name: "Analyzer".into(),
                file: "analyzer".into(),
                args: vec!["--check".into(), "source path".into()],
                timeout_ms: Some(5_000),
            },
            &|invocation: &CommandOutputOptions| {
                assert_eq!(invocation.file, PathBuf::from("analyzer"));
                assert_eq!(invocation.args, ["--check", "source path"]);
                assert_eq!(invocation.cwd, project.path());
                assert_eq!(invocation.timeout_ms, Some(5_000));
                Ok(output(0, Vec::new()))
            },
        )
        .expect("analysis result");
        assert_eq!(
            result,
            StaticAnalysisResult {
                tool: "Analyzer".into(),
                passed: true,
                exit_code: 0,
                summary: "Analyzer passed\nFull output: /tmp/analyzer.log (0 lines)".into(),
                output_file: Some("/tmp/analyzer.log".into()),
                line_count: Some(0),
            }
        );
    }

    #[test]
    fn failures_are_bounded_and_credentials_are_redacted() {
        let project = tempdir().expect("project directory");
        let result = run_static_analysis_with(
            project.path(),
            &StaticAnalysisCommand {
                name: "Analyzer".into(),
                file: "analyzer".into(),
                args: Vec::new(),
                timeout_ms: None,
            },
            &|_: &CommandOutputOptions| Ok(output(2, vec!["secret=hidden".into()])),
        )
        .expect("analysis result");
        assert!(!result.passed);
        assert!(result.summary.contains("secret=[REDACTED]"));
        assert!(!result.summary.contains("hidden"));
    }

    #[test]
    fn rejects_invalid_inputs_and_missing_executable() {
        let project = tempdir().expect("project directory");
        let command = StaticAnalysisCommand {
            name: "Analyzer".into(),
            file: "analyzer".into(),
            args: vec!["".into()],
            timeout_ms: None,
        };
        assert!(
            run_static_analysis_with(
                project.path(),
                &command,
                &|_: &CommandOutputOptions| unreachable!()
            )
            .unwrap_err()
            .contains("arguments")
        );
        let missing = StaticAnalysisCommand {
            args: Vec::new(),
            ..command
        };
        let error =
            run_static_analysis_with(project.path(), &missing, &|_: &CommandOutputOptions| {
                Ok(CommandOutput {
                    launch_error_code: Some("ENOENT".into()),
                    ..output(127, Vec::new())
                })
            })
            .unwrap_err();
        assert!(error.contains("not installed"));
    }
}
