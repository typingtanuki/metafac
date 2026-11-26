//! Ordered repository checks, persisted evidence, and validation policy.

use crate::command_output::{
    CapturedCommandRunner, CommandRunner, SystemCapturedCommandRunner, SystemCommandRunner,
};
use crate::compilers::{
    CompileResult, CompilerOptions, CompilerTool, detect_compiler, run_compiler_with,
};
use crate::container_check::{ContainerCheckResult, run_configured_container_check};
use crate::lighthouse::{LighthouseResult, run_configured_lighthouse};
use crate::linters::{LintResult, LinterOptions, LinterTool, detect_linters, run_linter_with};
use crate::process_diagnostics::sanitize_diagnostic_text;
use crate::security_scan::{SecurityScanResult, run_configured_security_scan};
use crate::source_snapshot::working_tree_fingerprint;
use crate::unit_tests::{
    TestFramework, TestScope, UnitTestOptions, UnitTestResult, detect_test_framework,
    run_unit_tests_with,
};
use std::path::Path;
type ProjectValidationProgressCallback<'a> =
    dyn Fn(&ProjectValidationProgress) -> Result<(), String> + 'a;

const CHECKS: [ProjectValidationCheck; 6] = [
    ProjectValidationCheck::Compile,
    ProjectValidationCheck::Lint,
    ProjectValidationCheck::Tests,
    ProjectValidationCheck::Security,
    ProjectValidationCheck::Container,
    ProjectValidationCheck::Lighthouse,
];

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum ProjectValidationCheck {
    Compile,
    Lint,
    Tests,
    Security,
    Container,
    Lighthouse,
}

impl ProjectValidationCheck {
    fn name(self) -> &'static str {
        match self {
            Self::Compile => "compile",
            Self::Lint => "lint",
            Self::Tests => "tests",
            Self::Security => "security",
            Self::Container => "container",
            Self::Lighthouse => "lighthouse",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectValidationCheckStatus {
    Passed,
    Failed,
    NotRun,
    NotConfigured,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectValidationCheckEvidence {
    pub check: ProjectValidationCheck,
    pub status: ProjectValidationCheckStatus,
    pub source_fingerprint: String,
    pub scope: String,
    pub tool: Option<String>,
    pub summary: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ProjectValidationPolicy {
    pub required_checks: Vec<ProjectValidationCheck>,
    pub minimum_checks: Option<usize>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectValidationOutcome {
    ChecksRun,
    NoChecks,
    Incomplete,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectValidationProgress {
    pub outcome: ProjectValidationOutcome,
    pub checks_run: Vec<ProjectValidationCheck>,
    pub check_evidence: Vec<ProjectValidationCheckEvidence>,
    pub policy: ProjectValidationPolicy,
    pub source_fingerprint: String,
    pub source_stable: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectValidationResults {
    pub compile: Option<CompileResult>,
    pub lint: Vec<LintResult>,
    pub tests: Option<UnitTestResult>,
    pub security: Option<SecurityScanResult>,
    pub container: Option<ContainerCheckResult>,
    pub lighthouse: Option<LighthouseResult>,
    pub outcome: ProjectValidationOutcome,
    pub checks_run: Vec<ProjectValidationCheck>,
    pub policy: ProjectValidationPolicy,
    pub source_fingerprint: String,
    pub source_stable: bool,
}

#[derive(Clone, Copy, Default)]
pub struct ProjectValidationRuntime<'a> {
    pub compiler: Option<&'a dyn CommandRunner>,
    pub linter: Option<&'a dyn CommandRunner>,
    pub tests: Option<&'a dyn CommandRunner>,
    pub security: Option<&'a dyn CapturedCommandRunner>,
    pub container: Option<&'a dyn CommandRunner>,
    pub lighthouse: Option<&'a dyn CapturedCommandRunner>,
    pub on_progress: Option<&'a ProjectValidationProgressCallback<'a>>,
}

#[derive(Clone, Debug, Default)]
pub struct ProjectValidationReviewSources {
    pub quality_review_source: Option<String>,
    pub request_review_source: Option<String>,
}

fn compiler_name(tool: CompilerTool) -> &'static str {
    match tool {
        CompilerTool::TypeScript => "tsc",
        CompilerTool::Java => "javac",
        CompilerTool::Gradle => "gradle",
    }
}

fn linter_name(tool: LinterTool) -> &'static str {
    match tool {
        LinterTool::Eslint => "eslint",
        LinterTool::Biome => "biome",
        LinterTool::Ktlint => "ktlint",
        LinterTool::Prettier => "prettier",
    }
}

fn test_framework_name(framework: TestFramework) -> &'static str {
    match framework {
        TestFramework::Jest => "jest",
        TestFramework::Node => "node",
        TestFramework::JUnit => "junit",
        TestFramework::Vitest => "vitest",
        TestFramework::Playwright => "playwright",
    }
}

fn test_scope_name(scope: TestScope) -> &'static str {
    match scope {
        TestScope::Unit => "unit",
        TestScope::Browser => "browser",
        TestScope::EndToEnd => "end-to-end",
    }
}

fn normalize_policy(
    mut policy: ProjectValidationPolicy,
) -> Result<ProjectValidationPolicy, String> {
    if policy.minimum_checks == Some(0) {
        return Err("Project validation minimumChecks must be a positive integer".into());
    }
    let mut unique = Vec::with_capacity(policy.required_checks.len());
    for check in policy.required_checks {
        if !unique.contains(&check) {
            unique.push(check);
        }
    }
    policy.required_checks = unique;
    Ok(policy)
}

fn unsupported(error: &str) -> bool {
    error.contains("No supported build configuration detected")
        || error.contains("No supported linter detected")
        || error.contains("No supported test framework detected")
}

fn progress_error(error: String) -> String {
    format!("Could not persist project validation progress: {error}")
}

fn report(
    runtime: &ProjectValidationRuntime<'_>,
    progress: &ProjectValidationProgress,
) -> Result<(), String> {
    if let Some(callback) = runtime.on_progress {
        callback(progress).map_err(progress_error)?;
    }
    Ok(())
}

fn evidence_for(progress: &mut ProjectValidationProgress, check: ProjectValidationCheck) -> usize {
    if let Some(index) = progress
        .check_evidence
        .iter()
        .position(|item| item.check == check && item.status == ProjectValidationCheckStatus::NotRun)
    {
        return index;
    }
    progress
        .check_evidence
        .push(ProjectValidationCheckEvidence {
            check,
            status: ProjectValidationCheckStatus::NotRun,
            source_fingerprint: progress.source_fingerprint.clone(),
            scope: "repository".into(),
            tool: None,
            summary: "Not run because an earlier check may have been interrupted.".into(),
        });
    progress.check_evidence.len() - 1
}

fn record(
    runtime: &ProjectValidationRuntime<'_>,
    progress: &mut ProjectValidationProgress,
    check: ProjectValidationCheck,
    tool: &str,
    passed: bool,
    summary: &str,
    scope: &str,
) -> Result<(), String> {
    let index = evidence_for(progress, check);
    let evidence = &mut progress.check_evidence[index];
    evidence.status = if passed {
        ProjectValidationCheckStatus::Passed
    } else {
        ProjectValidationCheckStatus::Failed
    };
    evidence.tool = Some(tool.to_owned());
    evidence.scope = scope.to_owned();
    evidence.summary = sanitize_diagnostic_text(summary, 500);
    progress.checks_run.push(check);
    report(runtime, progress)
}

fn not_configured(
    runtime: &ProjectValidationRuntime<'_>,
    progress: &mut ProjectValidationProgress,
    check: ProjectValidationCheck,
    summary: &str,
) -> Result<(), String> {
    let index = evidence_for(progress, check);
    progress.check_evidence[index].status = ProjectValidationCheckStatus::NotConfigured;
    progress.check_evidence[index].summary = summary.into();
    report(runtime, progress)
}

fn interrupted(
    runtime: &ProjectValidationRuntime<'_>,
    progress: &mut ProjectValidationProgress,
    check: ProjectValidationCheck,
    error: &str,
    tool: Option<&str>,
) -> Result<(), String> {
    let index = evidence_for(progress, check);
    let evidence = &mut progress.check_evidence[index];
    evidence.status = ProjectValidationCheckStatus::Failed;
    evidence.tool = tool.map(str::to_owned);
    evidence.summary = sanitize_diagnostic_text(error, 500);
    progress.checks_run.push(check);
    report(runtime, progress)?;
    Err(error.to_owned())
}

/// Runs supported repository validations in fixed order and publishes progress after each.
pub fn run_project_validations(
    repository_path: &Path,
    runtime: ProjectValidationRuntime<'_>,
    requested_policy: ProjectValidationPolicy,
) -> Result<ProjectValidationResults, String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    let policy = normalize_policy(requested_policy)?;
    let source_fingerprint = working_tree_fingerprint(repository_path)?;
    let mut progress = ProjectValidationProgress {
        outcome: ProjectValidationOutcome::Incomplete,
        checks_run: Vec::new(),
        check_evidence: CHECKS
            .iter()
            .map(|check| ProjectValidationCheckEvidence {
                check: *check,
                status: ProjectValidationCheckStatus::NotRun,
                source_fingerprint: source_fingerprint.clone(),
                scope: "repository".into(),
                tool: None,
                summary: "Not run because an earlier check may have been interrupted.".into(),
            })
            .collect(),
        policy: policy.clone(),
        source_fingerprint: source_fingerprint.clone(),
        source_stable: false,
    };
    report(&runtime, &progress)?;
    let mut results = ProjectValidationResults {
        compile: None,
        lint: Vec::new(),
        tests: None,
        security: None,
        container: None,
        lighthouse: None,
        outcome: ProjectValidationOutcome::Incomplete,
        checks_run: Vec::new(),
        policy,
        source_fingerprint,
        source_stable: false,
    };

    match detect_compiler(repository_path) {
        Ok(compiler) => {
            let options = CompilerOptions {
                project_path: repository_path.to_owned(),
                compiler: Some(compiler),
                timeout_ms: None,
            };
            let outcome =
                run_compiler_with(&options, runtime.compiler.unwrap_or(&SystemCommandRunner));
            match outcome {
                Ok(result) => {
                    record(
                        &runtime,
                        &mut progress,
                        ProjectValidationCheck::Compile,
                        compiler_name(result.compiler),
                        result.passed,
                        &result.summary,
                        "repository",
                    )?;
                    results.compile = Some(result);
                }
                Err(error) => {
                    return interrupted(
                        &runtime,
                        &mut progress,
                        ProjectValidationCheck::Compile,
                        &error,
                        None,
                    )
                    .and(Err(error));
                }
            }
        }
        Err(error) if unsupported(&error) => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Compile,
            "No supported compiler or build configuration was detected.",
        )?,
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Compile,
                &error,
                None,
            )
            .and(Err(error));
        }
    }

    match detect_linters(repository_path) {
        Ok(linters) if linters.is_empty() => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Lint,
            "No supported linter was detected.",
        )?,
        Ok(linters) => {
            for linter in linters {
                let options = LinterOptions {
                    project_path: repository_path.to_owned(),
                    tool: Some(linter),
                    timeout_ms: None,
                };
                match run_linter_with(&options, runtime.linter.unwrap_or(&SystemCommandRunner)) {
                    Ok(result) => {
                        record(
                            &runtime,
                            &mut progress,
                            ProjectValidationCheck::Lint,
                            linter_name(result.tool),
                            result.passed,
                            &result.summary,
                            "repository",
                        )?;
                        results.lint.push(result);
                    }
                    Err(error) => {
                        return interrupted(
                            &runtime,
                            &mut progress,
                            ProjectValidationCheck::Lint,
                            &error,
                            Some(&format!("{linter:?}")),
                        )
                        .and(Err(error));
                    }
                }
            }
        }
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Lint,
                &error,
                None,
            )
            .and(Err(error));
        }
    }

    match detect_test_framework(repository_path) {
        Ok(framework) => {
            let options = UnitTestOptions {
                project_path: repository_path.to_owned(),
                framework: Some(framework),
                scope: None,
                projects: Vec::new(),
                timeout_ms: None,
            };
            match run_unit_tests_with(&options, runtime.tests.unwrap_or(&SystemCommandRunner)) {
                Ok(result) => {
                    record(
                        &runtime,
                        &mut progress,
                        ProjectValidationCheck::Tests,
                        test_framework_name(result.framework),
                        result.passed,
                        &result.summary,
                        test_scope_name(result.scope),
                    )?;
                    results.tests = Some(result);
                }
                Err(error) => {
                    return interrupted(
                        &runtime,
                        &mut progress,
                        ProjectValidationCheck::Tests,
                        &error,
                        None,
                    )
                    .and(Err(error));
                }
            }
        }
        Err(error) if unsupported(&error) => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Tests,
            "No supported test framework was detected.",
        )?,
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Tests,
                &error,
                None,
            )
            .and(Err(error));
        }
    }

    match run_configured_security_scan(
        repository_path,
        runtime.security.unwrap_or(&SystemCapturedCommandRunner),
    ) {
        Ok(Some(result)) => {
            let summary = format!(
                "{} policy: {}",
                match result.policy {
                    crate::security_scan::SecurityScanPolicy::Blocking => "blocking",
                    crate::security_scan::SecurityScanPolicy::Advisory => "advisory",
                },
                result.summary
            );
            record(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Security,
                result.tool,
                result.passed,
                &summary,
                "repository",
            )?;
            results.security = Some(result);
        }
        Ok(None) => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Security,
            "No security scan is configured.",
        )?,
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Security,
                &error,
                Some("osv-scanner"),
            )
            .and(Err(error));
        }
    }

    match run_configured_container_check(
        repository_path,
        runtime.container.unwrap_or(&SystemCommandRunner),
    ) {
        Ok(Some(result)) => {
            record(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Container,
                match result.provider {
                    crate::container_check::ContainerProvider::Docker => "docker",
                    crate::container_check::ContainerProvider::Podman => "podman",
                },
                result.passed,
                &result.summary,
                "repository",
            )?;
            results.container = Some(result);
        }
        Ok(None) => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Container,
            "No container check is configured.",
        )?,
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Container,
                &error,
                None,
            )
            .and(Err(error));
        }
    }

    match run_configured_lighthouse(
        repository_path,
        runtime.lighthouse.unwrap_or(&SystemCapturedCommandRunner),
    ) {
        Ok(Some(result)) => {
            record(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Lighthouse,
                result.tool,
                result.passed,
                &result.summary,
                "repository",
            )?;
            results.lighthouse = Some(result);
        }
        Ok(None) => not_configured(
            &runtime,
            &mut progress,
            ProjectValidationCheck::Lighthouse,
            "No Lighthouse audit is configured.",
        )?,
        Err(error) => {
            return interrupted(
                &runtime,
                &mut progress,
                ProjectValidationCheck::Lighthouse,
                &error,
                Some("lighthouse"),
            )
            .and(Err(error));
        }
    }

    results.outcome = if progress.checks_run.is_empty() {
        ProjectValidationOutcome::NoChecks
    } else {
        ProjectValidationOutcome::ChecksRun
    };
    progress.outcome = results.outcome;
    progress.source_stable =
        working_tree_fingerprint(repository_path)? == results.source_fingerprint;
    results.source_stable = progress.source_stable;
    results.checks_run = progress.checks_run.clone();
    report(&runtime, &progress)?;
    Ok(results)
}

fn failed_results(results: &ProjectValidationResults) -> Vec<String> {
    let mut failures = Vec::new();
    if let Some(result) = results.compile.as_ref().filter(|result| !result.passed) {
        failures.push(result.summary.clone());
    }
    failures.extend(
        results
            .lint
            .iter()
            .filter(|result| !result.passed)
            .map(|result| result.summary.clone()),
    );
    if let Some(result) = results.tests.as_ref().filter(|result| !result.passed) {
        failures.push(result.summary.clone());
    }
    if let Some(result) = results.security.as_ref().filter(|result| !result.passed) {
        failures.push(result.summary.clone());
    }
    if let Some(result) = results.container.as_ref().filter(|result| !result.passed) {
        failures.push(result.summary.clone());
    }
    if let Some(result) = results.lighthouse.as_ref().filter(|result| !result.passed) {
        failures.push(result.summary.clone());
    }
    failures
}

/// Lists failed checks and source/policy evidence that invalidates the result.
pub fn failed_project_validation_checks(
    results: &ProjectValidationResults,
    sources: &ProjectValidationReviewSources,
) -> Vec<String> {
    let mut failures = failed_results(results);
    if results.outcome == ProjectValidationOutcome::NoChecks || results.checks_run.is_empty() {
        failures.insert(0, "No project validation checks were executed.".into());
    }
    let missing: Vec<_> = results
        .policy
        .required_checks
        .iter()
        .filter(|check| !results.checks_run.contains(check))
        .map(|check| check.name())
        .collect();
    if !missing.is_empty() {
        failures.insert(
            0,
            format!(
                "Required project checks did not run: {}.",
                missing.join(", ")
            ),
        );
    }
    if let Some(minimum) = results
        .policy
        .minimum_checks
        .filter(|minimum| results.checks_run.len() < *minimum)
    {
        failures.insert(
            0,
            format!(
                "Project validation policy requires at least {minimum} checks; {} ran.",
                results.checks_run.len()
            ),
        );
    }
    if !results.source_stable {
        failures.insert(
            0,
            "Source tree changed while project checks ran; review and validation must be repeated."
                .into(),
        );
    }
    if let (Some(quality), Some(request)) = (
        &sources.quality_review_source,
        &sources.request_review_source,
    ) {
        if quality != request || quality != &results.source_fingerprint {
            failures.insert(0, "The source tree checked does not match the tree reviewed; review and validation must be repeated.".into());
        }
    }
    failures
}

/// Converts validation evidence into the gate result required by a caller.
pub fn check_project_validations(
    results: Option<&ProjectValidationResults>,
    sources: &ProjectValidationReviewSources,
) -> Result<(), String> {
    let Some(results) = results else {
        return Err("Project validation did not produce results.".into());
    };
    let failures = failed_project_validation_checks(results, sources);
    if results.outcome == ProjectValidationOutcome::NoChecks || results.checks_run.is_empty() {
        return Err(failures.join(" "));
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!("Project checks failed: {}", failures.join("; ")))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ProjectValidationCheck, ProjectValidationCheckStatus, ProjectValidationOutcome,
        ProjectValidationPolicy, ProjectValidationProgress, ProjectValidationReviewSources,
        ProjectValidationRuntime, check_project_validations, failed_project_validation_checks,
        run_project_validations,
    };
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::cell::RefCell;
    use std::fs;
    use std::process::Command;
    use tempfile::tempdir;

    fn repository() -> tempfile::TempDir {
        let root = tempdir().expect("project directory");
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.name", "Validation Test"],
            vec!["config", "user.email", "test@example.test"],
        ] {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(root.path())
                    .status()
                    .expect("git")
                    .success()
            );
        }
        fs::write(root.path().join("initial.txt"), "seed\n").expect("seed");
        assert!(
            Command::new("git")
                .args(["add", "-A"])
                .current_dir(root.path())
                .status()
                .expect("git add")
                .success()
        );
        assert!(
            Command::new("git")
                .args(["commit", "-qm", "initial"])
                .current_dir(root.path())
                .status()
                .expect("git commit")
                .success()
        );
        root
    }

    fn output() -> CommandOutput {
        CommandOutput {
            exit_code: 0,
            output_file: "/tmp/validation.log".into(),
            line_count: 0,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn empty_repository_produces_complete_no_check_evidence_and_fails_the_gate() {
        let project = repository();
        let events = RefCell::new(Vec::<ProjectValidationProgress>::new());
        let runtime = ProjectValidationRuntime {
            on_progress: Some(&|progress: &ProjectValidationProgress| {
                events.borrow_mut().push(progress.clone());
                Ok(())
            }),
            ..ProjectValidationRuntime::default()
        };
        let result =
            run_project_validations(project.path(), runtime, ProjectValidationPolicy::default())
                .expect("validation");
        assert_eq!(result.outcome, ProjectValidationOutcome::NoChecks);
        assert!(result.source_stable);
        assert!(result.checks_run.is_empty());
        let final_progress = events.borrow().last().unwrap().clone();
        assert_eq!(final_progress.check_evidence.len(), 6);
        assert!(
            final_progress
                .check_evidence
                .iter()
                .all(|evidence| evidence.status == ProjectValidationCheckStatus::NotConfigured)
        );
        assert_eq!(
            events.borrow().first().unwrap().outcome,
            ProjectValidationOutcome::Incomplete
        );
        assert_eq!(
            events.borrow().last().unwrap().outcome,
            ProjectValidationOutcome::NoChecks
        );
        assert!(
            check_project_validations(Some(&result), &ProjectValidationReviewSources::default())
                .unwrap_err()
                .contains("No project validation checks were executed")
        );
    }

    #[test]
    fn configured_tools_run_in_order_and_policy_requires_matching_source() {
        let project = repository();
        fs::write(project.path().join("tsconfig.json"), "{}").expect("typescript config");
        fs::write(project.path().join(".eslintrc.json"), "{}").expect("eslint config");
        fs::write(
            project.path().join("package.json"),
            r#"{"scripts":{"test":"node --test"}}"#,
        )
        .expect("package");
        fs::create_dir(project.path().join("test")).expect("tests");
        fs::write(
            project.path().join("test/example.test.js"),
            "import test from 'node:test';",
        )
        .expect("test file");
        let commands = RefCell::new(Vec::new());
        let runner = |command: &CommandOutputOptions| {
            commands
                .borrow_mut()
                .push(command.file.to_string_lossy().into_owned());
            Ok(output())
        };
        let required_checks = vec![
            ProjectValidationCheck::Compile,
            ProjectValidationCheck::Lint,
            ProjectValidationCheck::Tests,
        ];
        let policy = ProjectValidationPolicy {
            required_checks: [required_checks.clone(), required_checks].concat(),
            minimum_checks: Some(3),
        };
        let result = run_project_validations(
            project.path(),
            ProjectValidationRuntime {
                compiler: Some(&runner),
                linter: Some(&runner),
                tests: Some(&runner),
                ..ProjectValidationRuntime::default()
            },
            policy,
        )
        .expect("validation");
        assert_eq!(commands.borrow().as_slice(), ["tsc", "npm", "npm"]);
        assert_eq!(
            result.checks_run,
            [
                ProjectValidationCheck::Compile,
                ProjectValidationCheck::Lint,
                ProjectValidationCheck::Tests
            ]
        );
        assert!(result.source_stable);
        assert!(result.policy.required_checks.len() == 3);
        let same = ProjectValidationReviewSources {
            quality_review_source: Some(result.source_fingerprint.clone()),
            request_review_source: Some(result.source_fingerprint.clone()),
        };
        assert!(check_project_validations(Some(&result), &same).is_ok());
        let stale = ProjectValidationReviewSources {
            quality_review_source: Some("stale".into()),
            request_review_source: Some("stale".into()),
        };
        assert!(
            failed_project_validation_checks(&result, &stale)
                .iter()
                .any(|failure| failure.contains("does not match"))
        );
    }

    #[test]
    fn progress_persistence_failure_is_not_swallowed() {
        let project = repository();
        let callback = |_: &ProjectValidationProgress| Err("storage is unavailable".into());
        assert!(
            run_project_validations(
                project.path(),
                ProjectValidationRuntime {
                    on_progress: Some(&callback),
                    ..ProjectValidationRuntime::default()
                },
                ProjectValidationPolicy::default()
            )
            .unwrap_err()
            .contains("Could not persist project validation progress")
        );
    }

    #[test]
    fn gate_rejects_missing_required_checks_unstable_sources_and_no_results() {
        let project = repository();
        let result = run_project_validations(
            project.path(),
            ProjectValidationRuntime::default(),
            ProjectValidationPolicy {
                required_checks: vec![ProjectValidationCheck::Compile],
                minimum_checks: Some(1),
            },
        )
        .expect("validation");
        assert!(
            check_project_validations(None, &ProjectValidationReviewSources::default())
                .unwrap_err()
                .contains("did not produce results")
        );
        let failures =
            failed_project_validation_checks(&result, &ProjectValidationReviewSources::default());
        assert!(
            failures
                .iter()
                .any(|failure| failure.contains("Required project checks did not run: compile"))
        );
        assert!(
            failures
                .iter()
                .any(|failure| failure.contains("at least 1 checks"))
        );
        assert!(
            run_project_validations(
                project.path(),
                ProjectValidationRuntime::default(),
                ProjectValidationPolicy {
                    minimum_checks: Some(0),
                    ..ProjectValidationPolicy::default()
                }
            )
            .unwrap_err()
            .contains("positive integer")
        );
    }
}
