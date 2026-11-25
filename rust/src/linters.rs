//! Project linter discovery and shell-free execution.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LinterTool {
    Eslint,
    Biome,
    Ktlint,
    Prettier,
}

impl LinterTool {
    fn name(self) -> &'static str {
        match self {
            Self::Eslint => "eslint",
            Self::Biome => "biome",
            Self::Ktlint => "ktlint",
            Self::Prettier => "prettier",
        }
    }
}

#[derive(Clone, Debug)]
pub struct LinterOptions {
    pub project_path: PathBuf,
    pub tool: Option<LinterTool>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LintResult {
    pub tool: LinterTool,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn package_json(root: &Path) -> Result<Value, String> {
    match fs::read_to_string(root.join("package.json")) {
        Ok(contents) => serde_json::from_str(&contents)
            .map_err(|_| "Could not parse project package.json".to_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(_) => Err("Could not parse project package.json".into()),
    }
}

fn configured(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Null) | None => false,
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_f64().is_some_and(|number| number != 0.0),
        Some(Value::String(value)) => !value.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn dependency_configured(package: &Value, name: &str) -> bool {
    ["devDependencies", "dependencies"]
        .iter()
        .any(|field| configured(package.get(field).and_then(|value| value.get(name))))
}

fn entries(root: &Path) -> Result<Vec<String>, String> {
    let entries = fs::read_dir(root).map_err(|error| {
        format!(
            "Could not read project directory {}: {error}",
            root.display()
        )
    })?;
    entries
        .map(|entry| {
            entry
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .map_err(|error| format!("Could not read project entry: {error}"))
        })
        .collect()
}

/// Detects all configured supported linters in established order.
pub fn detect_linters(project_path: &Path) -> Result<Vec<LinterTool>, String> {
    let package = package_json(project_path)?;
    let files = entries(project_path)?;
    let mut found = Vec::new();
    if files
        .iter()
        .any(|file| file.starts_with("eslint.config.") || file.starts_with(".eslintrc"))
        || dependency_configured(&package, "eslint")
    {
        found.push(LinterTool::Eslint);
    }
    if files
        .iter()
        .any(|file| file == "biome.json" || file == "biome.jsonc")
        || dependency_configured(&package, "@biomejs/biome")
    {
        found.push(LinterTool::Biome);
    }
    if files
        .iter()
        .any(|file| file.starts_with(".prettierrc") || file.starts_with("prettier.config."))
        || dependency_configured(&package, "prettier")
    {
        found.push(LinterTool::Prettier);
    }
    if files.iter().any(|file| file.starts_with(".ktlint"))
        || ["build.gradle.kts", "build.gradle"]
            .iter()
            .filter_map(|file| fs::read_to_string(project_path.join(file)).ok())
            .any(|contents| contents.to_lowercase().contains("ktlint"))
    {
        found.push(LinterTool::Ktlint);
    }
    Ok(found)
}

/// Detects one linter, rejecting both missing and ambiguous configuration.
pub fn detect_linter(project_path: &Path) -> Result<LinterTool, String> {
    let found = detect_linters(project_path)?;
    match found.as_slice() {
        [] => {
            Err("No supported linter detected; configure a linter or pass tool explicitly".into())
        }
        [tool] => Ok(*tool),
        _ => Err(format!(
            "Multiple linters detected ({}); select one explicitly",
            found
                .iter()
                .map(|tool| tool.name())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<u64, String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Linter timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

fn command_for(tool: LinterTool) -> (PathBuf, Vec<String>) {
    match tool {
        LinterTool::Eslint => (
            "npm".into(),
            vec![
                "exec".into(),
                "--offline".into(),
                "--".into(),
                "eslint".into(),
                ".".into(),
            ],
        ),
        LinterTool::Biome => (
            "npm".into(),
            vec![
                "exec".into(),
                "--offline".into(),
                "--".into(),
                "biome".into(),
                "lint".into(),
                ".".into(),
            ],
        ),
        LinterTool::Ktlint => ("ktlint".into(), vec![".".into(), "--reporter=plain".into()]),
        LinterTool::Prettier => (
            "npm".into(),
            vec![
                "exec".into(),
                "--offline".into(),
                "--".into(),
                "prettier".into(),
                "--check".into(),
                ".".into(),
            ],
        ),
    }
}

fn output_reference(result: &CommandOutput) -> String {
    full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    )
}

fn lint_result(tool: LinterTool, result: &CommandOutput) -> LintResult {
    let passed = result.exit_code == 0;
    let summary = if passed {
        format!("{} passed{}", tool.name(), output_reference(result))
    } else {
        format!(
            "{} reported issues (exit {}){}{}",
            tool.name(),
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail)),
            output_reference(result)
        )
    };
    LintResult {
        tool,
        passed,
        exit_code: result.exit_code,
        summary,
        output_file: Some(result.output_file.clone()),
        line_count: Some(result.line_count),
    }
}

/// Runs an explicitly selected or uniquely detected linter.
pub fn run_linter(options: &LinterOptions) -> Result<LintResult, String> {
    run_linter_with(options, &SystemCommandRunner)
}

/// Runs a linter through an injectable command boundary.
pub fn run_linter_with(
    options: &LinterOptions,
    runner: &dyn CommandRunner,
) -> Result<LintResult, String> {
    if options.project_path.as_os_str().is_empty()
        || options.project_path.to_string_lossy().trim().is_empty()
    {
        return Err("Project path is required".into());
    }
    let root = if options.project_path.is_absolute() {
        options.project_path.clone()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("Could not resolve project path: {error}"))?
            .join(&options.project_path)
    };
    let timeout = validate_timeout(options.timeout_ms)?;
    let tool = match options.tool {
        Some(tool) => tool,
        None => detect_linter(&root)?,
    };
    let (file, args) = command_for(tool);
    let command = CommandOutputOptions {
        file,
        args,
        cwd: root,
        tail_lines: Some(TAIL_LINES),
        timeout_ms: Some(timeout),
        print_tail: false,
    };
    let result = runner.run(&command).map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err(format!("Linter timed out{}", output_reference(&result)));
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "{} is not installed{}",
            command.file.display(),
            output_reference(&result)
        ));
    }
    Ok(lint_result(tool, &result))
}

#[cfg(test)]
mod tests {
    use super::{
        LintResult, LinterOptions, LinterTool, detect_linter, detect_linters, run_linter_with,
    };
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn output(exit_code: i32, tail: Vec<String>) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: PathBuf::from("/tmp/linter.log"),
            line_count: tail.len(),
            tail,
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn discovery_finds_configured_linters_and_rejects_ambiguity() {
        let project = tempdir().expect("project directory");
        let root = project.path();
        fs::write(root.join("eslint.config.js"), "export default [];").expect("ESLint config");
        assert_eq!(detect_linter(root), Ok(LinterTool::Eslint));
        fs::write(root.join("biome.json"), "{}").expect("Biome config");
        assert_eq!(
            detect_linters(root).expect("multiple configured linters"),
            [LinterTool::Eslint, LinterTool::Biome]
        );
        assert!(
            detect_linter(root)
                .unwrap_err()
                .contains("Multiple linters detected")
        );
    }

    #[test]
    fn package_dependencies_and_ktlint_configuration_are_detected() {
        let project = tempdir().expect("project directory");
        let root = project.path();
        fs::write(
            root.join("package.json"),
            r#"{"devDependencies":{"prettier":"*","@biomejs/biome":"*"}}"#,
        )
        .expect("package manifest");
        fs::write(
            root.join("build.gradle.kts"),
            "id(\"org.jlleitschuh.gradle.ktlint\")",
        )
        .expect("Gradle configuration");
        assert_eq!(
            detect_linters(root).expect("detected linters"),
            [LinterTool::Biome, LinterTool::Prettier, LinterTool::Ktlint]
        );
    }

    #[test]
    fn selected_linter_runs_offline_without_a_shell_and_redacts_failures() {
        let project = tempdir().expect("project directory");
        let result = run_linter_with(
            &LinterOptions {
                project_path: project.path().to_owned(),
                tool: Some(LinterTool::Prettier),
                timeout_ms: None,
            },
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file, PathBuf::from("npm"));
                assert_eq!(
                    command.args,
                    ["exec", "--offline", "--", "prettier", "--check", "."]
                );
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, Some(30_000));
                Ok(output(
                    1,
                    vec!["format issue".into(), "API_TOKEN=secret".into()],
                ))
            },
        )
        .expect("linter result");
        assert_eq!(
            result,
            LintResult {
                tool: LinterTool::Prettier,
                passed: false,
                exit_code: 1,
                summary: "prettier reported issues (exit 1)\nCheck output (untrusted; truncated):\nformat issue\nAPI_TOKEN=[REDACTED]\nFull output: /tmp/linter.log (2 lines)".into(),
                output_file: Some("/tmp/linter.log".into()),
                line_count: Some(2),
            }
        );
    }

    #[test]
    fn rejects_missing_configuration_malformed_package_and_invalid_timeout() {
        let project = tempdir().expect("project directory");
        assert!(
            detect_linter(project.path())
                .unwrap_err()
                .contains("No supported linter")
        );
        fs::write(project.path().join("package.json"), "{").expect("invalid manifest");
        assert!(
            detect_linter(project.path())
                .unwrap_err()
                .contains("Could not parse")
        );
        let error = run_linter_with(
            &LinterOptions {
                project_path: project.path().to_owned(),
                tool: Some(LinterTool::Eslint),
                timeout_ms: Some(500),
            },
            &|_: &CommandOutputOptions| {
                unreachable!("invalid timeout must stop before process launch")
            },
        )
        .unwrap_err();
        assert!(error.contains("timeout must be between"));
    }
}
