//! Test framework discovery and explicitly scoped test execution.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use regex::Regex;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 60_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TestFramework {
    Jest,
    Node,
    JUnit,
    Vitest,
    Playwright,
}

impl TestFramework {
    fn name(self) -> &'static str {
        match self {
            Self::Jest => "jest",
            Self::Node => "node",
            Self::JUnit => "junit",
            Self::Vitest => "vitest",
            Self::Playwright => "playwright",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TestScope {
    Unit,
    Browser,
    EndToEnd,
}

impl TestScope {
    fn name(self) -> &'static str {
        match self {
            Self::Unit => "unit",
            Self::Browser => "browser",
            Self::EndToEnd => "end-to-end",
        }
    }
}

#[derive(Clone, Debug)]
pub struct UnitTestOptions {
    pub project_path: PathBuf,
    pub framework: Option<TestFramework>,
    pub scope: Option<TestScope>,
    pub projects: Vec<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnitTestResult {
    pub framework: TestFramework,
    pub scope: TestScope,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn read_json(path: &Path) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str(&contents)
            .map_err(|_| format!("Could not parse {}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(_) => Err(format!("Could not parse {}", path.display())),
    }
}

fn read_optional(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_default()
}

fn has_node_test_import(path: &Path) -> bool {
    static NODE_TEST_IMPORT: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r#"from\s*["']node:test["']|require\(["']node:test["']\)"#)
            .expect("valid node:test import pattern")
    });
    fs::read_to_string(path).is_ok_and(|contents| NODE_TEST_IMPORT.is_match(&contents))
}

fn entries(directory: &Path) -> Result<Vec<fs::DirEntry>, String> {
    let entries = fs::read_dir(directory).map_err(|error| {
        format!(
            "Could not read project directory {}: {error}",
            directory.display()
        )
    })?;
    entries
        .map(|entry| entry.map_err(|error| format!("Could not read project entry: {error}")))
        .collect()
}

fn is_node_test_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|extension| extension.to_str()),
        Some("js" | "cjs" | "mjs" | "ts" | "cts" | "mts")
    )
}

/// Detects Jest, node:test, or JUnit and rejects ambiguous projects.
pub fn detect_test_framework(project_path: &Path) -> Result<TestFramework, String> {
    let package = read_json(&project_path.join("package.json"))?;
    let files = entries(project_path)?;
    let gradle_path = if files
        .iter()
        .any(|entry| entry.file_name() == "build.gradle.kts")
    {
        project_path.join("build.gradle.kts")
    } else {
        project_path.join("build.gradle")
    };
    let gradle = read_optional(&gradle_path);
    let pom = read_optional(&project_path.join("pom.xml"));
    let mut found = Vec::new();

    let jest_configured = ["devDependencies", "dependencies"].iter().any(|field| {
        package
            .get(field)
            .and_then(|value| value.get("jest"))
            .is_some_and(|value| !value.is_null() && value != false && value != "")
    }) || package.get("jest").is_some_and(|value| !value.is_null())
        || files.iter().any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("jest.config.")
        });
    if jest_configured {
        found.push(TestFramework::Jest);
    }

    let package_test_script = package
        .get("scripts")
        .and_then(|scripts| scripts.get("test"))
        .and_then(Value::as_str);
    static NODE_TEST_SCRIPT: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"node\s+(?:--import\s+\S+\s+)?--test").expect("valid node test script pattern")
    });
    let mut node_test = package_test_script.is_some_and(|script| NODE_TEST_SCRIPT.is_match(script));
    if !node_test {
        for directory in ["test", "tests", "src"] {
            let entries = match entries(&project_path.join(directory)) {
                Ok(entries) => entries,
                Err(_) => continue,
            };
            if entries.iter().any(|entry| {
                entry.file_type().is_ok_and(|kind| kind.is_file())
                    && is_node_test_file(&entry.path())
                    && has_node_test_import(&entry.path())
            }) {
                node_test = true;
                break;
            }
        }
    }
    if node_test {
        found.push(TestFramework::Node);
    }
    if gradle.to_lowercase().contains("junit") || pom.to_lowercase().contains("junit") {
        found.push(TestFramework::JUnit);
    }

    match found.as_slice() {
        [] => Err("No supported test framework detected; configure Jest, node:test, or JUnit, or explicitly select Vitest or Playwright and its test scope".into()),
        [framework] => Ok(*framework),
        _ => Err(format!(
            "Multiple unit test frameworks detected ({}); select one explicitly",
            found.iter().map(|framework| framework.name()).collect::<Vec<_>>().join(", ")
        )),
    }
}

fn validate_scope(
    framework: TestFramework,
    scope: TestScope,
    projects: &[String],
) -> Result<(), String> {
    static PROJECT_NAME: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$").expect("valid project name pattern")
    });
    if projects.len() > 32
        || projects
            .iter()
            .any(|project| !PROJECT_NAME.is_match(project))
    {
        return Err("projects must contain at most 32 valid test project names".into());
    }
    let mut unique = projects.to_vec();
    unique.sort();
    unique.dedup();
    if unique.len() != projects.len() {
        return Err("projects must not contain duplicates".into());
    }
    if scope == TestScope::Unit && framework == TestFramework::Playwright {
        return Err("Playwright requires browser or end-to-end scope".into());
    }
    if scope == TestScope::Browser {
        if framework != TestFramework::Vitest && framework != TestFramework::Playwright {
            return Err("Browser scope requires Vitest browser mode or Playwright".into());
        }
        if projects.is_empty() {
            return Err("Browser scope requires explicit configured project names".into());
        }
    }
    if scope == TestScope::EndToEnd && framework != TestFramework::Playwright {
        return Err("End-to-end scope requires Playwright".into());
    }
    if !projects.is_empty()
        && framework != TestFramework::Vitest
        && framework != TestFramework::Playwright
    {
        return Err("Configured projects are supported only by Vitest and Playwright".into());
    }
    Ok(())
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<u64, String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Test timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

fn npm_args(tool: &str, args: &[String]) -> Vec<String> {
    [
        vec!["exec".into(), "--offline".into(), "--".into(), tool.into()],
        args.to_vec(),
    ]
    .concat()
}

fn command_for(
    root: &Path,
    framework: TestFramework,
    _scope: TestScope,
    projects: &[String],
) -> Result<(PathBuf, Vec<String>), String> {
    match framework {
        TestFramework::Jest => Ok(("npm".into(), npm_args("jest", &["--runInBand".into()]))),
        TestFramework::Node => {
            let package = read_json(&root.join("package.json"))?;
            if package
                .get("scripts")
                .and_then(|scripts| scripts.get("test"))
                .and_then(Value::as_str)
                .is_some()
            {
                Ok(("npm".into(), vec!["test".into()]))
            } else {
                Ok(("node".into(), vec!["--test".into()]))
            }
        }
        TestFramework::Vitest => {
            let args = projects
                .iter()
                .map(|project| format!("--project={project}"))
                .collect::<Vec<_>>();
            Ok((
                "npm".into(),
                npm_args("vitest", &[vec!["run".into()], args].concat()),
            ))
        }
        TestFramework::Playwright => {
            let args = projects
                .iter()
                .map(|project| format!("--project={project}"))
                .collect::<Vec<_>>();
            Ok((
                "npm".into(),
                npm_args("playwright", &[vec!["test".into()], args].concat()),
            ))
        }
        TestFramework::JUnit => {
            let wrapper = if cfg!(windows) {
                root.join("gradlew.bat")
            } else {
                root.join("gradlew")
            };
            if wrapper.is_file() {
                if cfg!(windows) {
                    let shell = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
                    return Ok((
                        shell.into(),
                        vec![
                            "/d".into(),
                            "/s".into(),
                            "/c".into(),
                            "\"gradlew.bat test\"".into(),
                        ],
                    ));
                }
                return Ok((PathBuf::from("./gradlew"), vec!["test".into()]));
            }
            if !root.join("pom.xml").is_file() {
                return Err("JUnit tests require a Gradle wrapper or Maven project".into());
            }
            let wrapper_name = if cfg!(windows) { "mvnw.cmd" } else { "mvnw" };
            let has_wrapper = root.join(wrapper_name).is_file();
            if cfg!(windows) {
                let script = if has_wrapper { "mvnw.cmd" } else { "mvn.cmd" };
                let shell = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
                Ok((
                    shell.into(),
                    vec![
                        "/d".into(),
                        "/s".into(),
                        "/c".into(),
                        format!("\"{script} --batch-mode test\""),
                    ],
                ))
            } else {
                Ok((
                    if has_wrapper {
                        "./mvnw".into()
                    } else {
                        "mvn".into()
                    },
                    vec!["--batch-mode".into(), "test".into()],
                ))
            }
        }
    }
}

fn output_reference(result: &CommandOutput) -> String {
    full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    )
}

fn test_result(
    framework: TestFramework,
    scope: TestScope,
    result: &CommandOutput,
) -> UnitTestResult {
    let passed = result.exit_code == 0;
    let label = scope.name();
    let summary = if passed {
        format!(
            "{} {label} tests passed{}",
            framework.name(),
            output_reference(result)
        )
    } else {
        format!(
            "{} {label} tests failed (exit {}){}{}",
            framework.name(),
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail)),
            output_reference(result)
        )
    };
    UnitTestResult {
        framework,
        scope,
        passed,
        exit_code: result.exit_code,
        summary,
        output_file: Some(result.output_file.clone()),
        line_count: Some(result.line_count),
    }
}

/// Runs a framework with explicit browser and end-to-end scope validation.
pub fn run_unit_tests(options: &UnitTestOptions) -> Result<UnitTestResult, String> {
    run_unit_tests_with(options, &SystemCommandRunner)
}

/// Runs the selected test framework through an injectable process boundary.
pub fn run_unit_tests_with(
    options: &UnitTestOptions,
    runner: &dyn CommandRunner,
) -> Result<UnitTestResult, String> {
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
    let framework = match options.framework {
        Some(framework) => framework,
        None => detect_test_framework(&root)?,
    };
    let scope = options.scope.unwrap_or(TestScope::Unit);
    validate_scope(framework, scope, &options.projects)?;
    let (file, args) = command_for(&root, framework, scope, &options.projects)?;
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
        return Err(format!(
            "{} {} tests timed out{}",
            framework.name(),
            scope.name(),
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
    Ok(test_result(framework, scope, &result))
}

#[cfg(test)]
mod tests {
    use super::{
        TestFramework, TestScope, UnitTestOptions, UnitTestResult, detect_test_framework,
        run_unit_tests_with,
    };
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/tests.log".into(),
            line_count: 0,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    fn options(root: &std::path::Path, framework: Option<TestFramework>) -> UnitTestOptions {
        UnitTestOptions {
            project_path: root.to_owned(),
            framework,
            scope: None,
            projects: Vec::new(),
            timeout_ms: None,
        }
    }

    #[test]
    fn detection_recognizes_jest_node_tests_and_junit_but_not_implicit_browser_runners() {
        let project = tempdir().expect("project directory");
        let root = project.path();
        fs::write(
            root.join("package.json"),
            json!({"devDependencies":{"jest":"*"}}).to_string(),
        )
        .expect("package");
        assert_eq!(detect_test_framework(root), Ok(TestFramework::Jest));
        fs::write(
            root.join("package.json"),
            json!({"devDependencies":{"vitest":"*"}}).to_string(),
        )
        .expect("package");
        assert!(
            detect_test_framework(root)
                .unwrap_err()
                .contains("explicitly select Vitest")
        );
        fs::write(
            root.join("package.json"),
            json!({"scripts":{"test":"node --import tsx --test"}}).to_string(),
        )
        .expect("package");
        assert_eq!(detect_test_framework(root), Ok(TestFramework::Node));
        fs::write(
            root.join("pom.xml"),
            "<dependency>junit-jupiter</dependency>",
        )
        .expect("Maven config");
        assert!(
            detect_test_framework(root)
                .unwrap_err()
                .contains("Multiple unit test frameworks")
        );
    }

    #[test]
    fn node_test_imports_are_discovered_in_supported_test_directories() {
        let project = tempdir().expect("project directory");
        fs::create_dir(project.path().join("test")).expect("test directory");
        fs::write(
            project.path().join("test/example.test.ts"),
            "import { test } from 'node:test';",
        )
        .expect("node test source");
        assert_eq!(
            detect_test_framework(project.path()),
            Ok(TestFramework::Node)
        );
    }

    #[test]
    fn jest_invocation_preserves_scope_and_failure_status() {
        let project = tempdir().expect("project directory");
        let result = run_unit_tests_with(
            &options(project.path(), Some(TestFramework::Jest)),
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file, PathBuf::from("npm"));
                assert_eq!(
                    command.args,
                    ["exec", "--offline", "--", "jest", "--runInBand"]
                );
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, Some(60_000));
                Ok(output(2))
            },
        )
        .expect("test result");
        assert_eq!(
            result,
            UnitTestResult {
                framework: TestFramework::Jest,
                scope: TestScope::Unit,
                passed: false,
                exit_code: 2,
                summary: "jest unit tests failed (exit 2)\nFull output: /tmp/tests.log (0 lines)"
                    .into(),
                output_file: Some("/tmp/tests.log".into()),
                line_count: Some(0),
            }
        );
    }

    #[test]
    fn browser_and_end_to_end_runs_require_explicit_supported_scopes() {
        let project = tempdir().expect("project directory");
        let mut test_options = options(project.path(), Some(TestFramework::Playwright));
        assert!(
            run_unit_tests_with(&test_options, &|_: &CommandOutputOptions| unreachable!())
                .unwrap_err()
                .contains("requires browser or end-to-end scope")
        );
        test_options.scope = Some(TestScope::Browser);
        assert!(
            run_unit_tests_with(&test_options, &|_: &CommandOutputOptions| unreachable!())
                .unwrap_err()
                .contains("requires explicit configured project names")
        );
        test_options.projects = vec!["chromium".into()];
        let result = run_unit_tests_with(&test_options, &|command: &CommandOutputOptions| {
            assert_eq!(
                command.args,
                [
                    "exec",
                    "--offline",
                    "--",
                    "playwright",
                    "test",
                    "--project=chromium"
                ]
            );
            Ok(output(0))
        })
        .expect("browser tests");
        assert_eq!(result.scope, TestScope::Browser);
        assert!(result.passed);

        test_options.scope = Some(TestScope::EndToEnd);
        test_options.projects.clear();
        let result = run_unit_tests_with(&test_options, &|command: &CommandOutputOptions| {
            assert_eq!(
                command.args,
                ["exec", "--offline", "--", "playwright", "test"]
            );
            Ok(output(0))
        })
        .expect("end-to-end tests");
        assert_eq!(result.scope, TestScope::EndToEnd);
    }

    #[test]
    fn rejects_invalid_test_scope_projects_and_timeout_before_execution() {
        let project = tempdir().expect("project directory");
        let mut test_options = options(project.path(), Some(TestFramework::Jest));
        test_options.scope = Some(TestScope::Browser);
        test_options.projects = vec!["chromium".into()];
        assert!(
            run_unit_tests_with(&test_options, &|_: &CommandOutputOptions| unreachable!())
                .unwrap_err()
                .contains("Browser scope requires")
        );
        test_options.scope = Some(TestScope::Unit);
        test_options.projects = vec!["bad project".into()];
        assert!(
            run_unit_tests_with(&test_options, &|_: &CommandOutputOptions| unreachable!())
                .unwrap_err()
                .contains("valid test project names")
        );
        test_options.projects.clear();
        test_options.timeout_ms = Some(500);
        assert!(
            run_unit_tests_with(&test_options, &|_: &CommandOutputOptions| unreachable!())
                .unwrap_err()
                .contains("timeout must be between")
        );
    }
}
