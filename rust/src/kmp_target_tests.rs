//! Caller-selected Kotlin Multiplatform target test tasks with bounded evidence.

use crate::command_output::{CommandOutput, CommandRunner, SystemCommandRunner};
use crate::process_diagnostics::{AgentFailureKind, full_output_reference, process_diagnostics};
use crate::source_snapshot::working_tree_fingerprint;
use crate::technology_commands::{
    TechnologyCommandError, create_gradle_task_command, run_technology_command,
};
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_TARGETS: usize = 64;
const MAX_PREREQUISITE_OUTPUT: usize = 512;
const MAX_TASK_LINE_SCAN_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpTestTarget {
    pub target: String,
    pub task: String,
    pub prerequisites: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KmpTestStatus {
    Executed,
    Skipped,
    Unavailable,
    Failed,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KmpTaskOutcome {
    UpToDate,
    FromCache,
    Skipped,
    NoSource,
    Failed,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KmpTestOutcome {
    Passed,
    Failed,
    ToolError,
    InvalidOutput,
    NoAvailableTargets,
    SourceChanged,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpPrerequisiteEvidence {
    pub command: String,
    pub available: bool,
    pub exit_code: Option<i32>,
    pub output: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpTargetResult {
    pub target: String,
    pub task: String,
    pub task_path: String,
    pub status: KmpTestStatus,
    pub exit_code: Option<i32>,
    pub args: Vec<String>,
    pub prerequisites: Vec<KmpPrerequisiteEvidence>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
    pub gradle_outcome: Option<KmpTaskOutcome>,
    pub failure: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpTestResult {
    pub targets: Vec<KmpTargetResult>,
    pub outcome: KmpTestOutcome,
    pub passed: bool,
    pub source_fingerprint: String,
    pub source_stable: bool,
    pub failure: Option<String>,
    pub failure_kind: Option<AgentFailureKind>,
}

/// Validates explicit targets and rejects broad or ambiguous Gradle task selections.
pub fn validate_kmp_test_targets(targets: &[KmpTestTarget]) -> Result<(), String> {
    if targets.is_empty() || targets.len() > MAX_TARGETS {
        return Err(
            "KMP test targets must contain between 1 and 64 explicit target/task pairs".into(),
        );
    }
    let mut names = HashSet::new();
    let mut tasks = HashSet::new();
    for target in targets {
        if target.target.trim().is_empty()
            || target.target.len() > 128
            || target.target.contains('\0')
        {
            return Err(
                "Each KMP target requires a non-empty label of at most 128 characters".into(),
            );
        }
        let task = target.task.as_str();
        let task_body = task.strip_prefix(':').unwrap_or(task);
        let mut task_bytes = task_body.bytes();
        if !task_bytes
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
            || !task_bytes.all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
        {
            return Err(
                "Each KMP test task must be a Gradle task path without command-line flags".into(),
            );
        }
        if task
            .split(':')
            .next_back()
            .is_some_and(|name| name.eq_ignore_ascii_case("allTests"))
        {
            return Err("Use explicit per-target Gradle test tasks instead of allTests".into());
        }
        let normalized = gradle_task_path(task);
        if !names.insert(target.target.as_str()) || !tasks.insert(normalized) {
            return Err("KMP test target labels and Gradle task paths must be unique".into());
        }
        let mut prerequisites = HashSet::new();
        if target.prerequisites.iter().any(|command| {
            command.is_empty()
                || !command
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
                || !prerequisites.insert(command)
        }) {
            return Err("KMP prerequisites must be unique executable names".into());
        }
    }
    Ok(())
}

fn gradle_task_path(task: &str) -> String {
    if task.starts_with(':') {
        task.to_owned()
    } else {
        format!(":{task}")
    }
}

fn task_evidence(
    output: &CommandOutput,
    task_path: &str,
    task: &str,
) -> Result<(bool, Option<KmpTaskOutcome>, bool), String> {
    let file = File::open(&output.output_file)
        .map_err(|error| format!("Could not read Gradle output: {error}"))?;
    if file.metadata().map_err(|error| error.to_string())?.len() > MAX_TASK_LINE_SCAN_BYTES {
        return Err("Gradle output exceeds the KMP task evidence scan limit".into());
    }
    let mut log = Vec::new();
    file.take(MAX_TASK_LINE_SCAN_BYTES + 1)
        .read_to_end(&mut log)
        .map_err(|error| error.to_string())?;
    if log.len() as u64 > MAX_TASK_LINE_SCAN_BYTES {
        return Err("Gradle output exceeds the KMP task evidence scan limit".into());
    }
    let text = String::from_utf8_lossy(&log);
    let task_names = [
        task.to_owned(),
        task.trim_start_matches(':').to_owned(),
        task_path.to_owned(),
        task_path.trim_start_matches(':').to_owned(),
    ];
    let mut found = false;
    let mut outcome = None;
    let mut missing = false;
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("> Task ") {
            let mut parts = rest.split_whitespace();
            if parts.next() == Some(task_path) {
                found = true;
                outcome = match parts.next() {
                    None => None,
                    Some("UP-TO-DATE") => Some(KmpTaskOutcome::UpToDate),
                    Some("FROM-CACHE") => Some(KmpTaskOutcome::FromCache),
                    Some("SKIPPED") => Some(KmpTaskOutcome::Skipped),
                    Some("NO-SOURCE") => Some(KmpTaskOutcome::NoSource),
                    Some("FAILED") => Some(KmpTaskOutcome::Failed),
                    Some(_) => None,
                };
            }
        }
        for quote in ['\'', '"'] {
            let marker = format!("Task {quote}");
            if let Some(start) = line.find(&marker) {
                let rest = &line[start + marker.len()..];
                if let Some(end) = rest.find(quote) {
                    if task_names.iter().any(|name| name == &rest[..end])
                        && rest[end + 1..].contains("not found")
                    {
                        missing = true;
                    }
                }
            }
        }
    }
    Ok((found, outcome, missing))
}

fn result_record(
    target: &KmpTestTarget,
    task_path: String,
    args: Vec<String>,
    output: &CommandOutput,
    status: KmpTestStatus,
    gradle_outcome: Option<KmpTaskOutcome>,
    failure: Option<String>,
) -> KmpTargetResult {
    KmpTargetResult {
        target: target.target.clone(),
        task: target.task.clone(),
        task_path,
        status,
        exit_code: Some(output.exit_code),
        args,
        prerequisites: Vec::new(),
        output_file: Some(output.output_file.clone()),
        line_count: Some(output.line_count),
        gradle_outcome,
        failure,
    }
}

/// Probes each declared executable before its target task and reports all target-level outcomes.
pub fn run_kmp_target_tests(
    root: &Path,
    targets: &[KmpTestTarget],
    runner: &dyn CommandRunner,
) -> Result<KmpTestResult, String> {
    validate_kmp_test_targets(targets)?;
    let root = if root.is_absolute() {
        root.to_owned()
    } else {
        std::env::current_dir()
            .map_err(|error| error.to_string())?
            .join(root)
    };
    let source_fingerprint = working_tree_fingerprint(&root)?;
    let mut results = Vec::new();
    let mut outcome = KmpTestOutcome::Passed;
    let mut failure = None;
    let mut failure_kind = None;

    for target in targets {
        let task_path = gradle_task_path(&target.task);
        let mut prerequisites = Vec::new();
        let mut unavailable = None;
        let mut prerequisite_failure = None;
        for prerequisite in &target.prerequisites {
            match run_technology_command(
                Path::new(prerequisite),
                &["--version".into()],
                &root,
                runner,
            ) {
                Ok(check) => {
                    let output = read_output(&check).unwrap_or_default();
                    let available = check.exit_code == 0;
                    prerequisites.push(KmpPrerequisiteEvidence {
                        command: prerequisite.clone(),
                        available,
                        exit_code: Some(check.exit_code),
                        output: (!output.trim().is_empty())
                            .then(|| truncate(&output, MAX_PREREQUISITE_OUTPUT)),
                    });
                    if !available {
                        unavailable = Some(prerequisite.clone());
                        break;
                    }
                }
                Err(TechnologyCommandError::Agent(error))
                    if error.failure_kind == AgentFailureKind::ToolNotFound =>
                {
                    prerequisites.push(KmpPrerequisiteEvidence {
                        command: prerequisite.clone(),
                        available: false,
                        exit_code: None,
                        output: Some(truncate(&error.to_string(), MAX_PREREQUISITE_OUTPUT)),
                    });
                    unavailable = Some(prerequisite.clone());
                    break;
                }
                Err(error) => {
                    prerequisite_failure = Some(error.to_string());
                    failure_kind = match error {
                        TechnologyCommandError::Agent(agent) => Some(agent.failure_kind),
                        _ => None,
                    };
                    break;
                }
            }
        }
        if let Some(message) = prerequisite_failure {
            outcome = KmpTestOutcome::ToolError;
            failure = Some(message);
            break;
        }
        if let Some(command) = unavailable {
            results.push(KmpTargetResult {
                target: target.target.clone(),
                task: target.task.clone(),
                task_path,
                status: KmpTestStatus::Unavailable,
                exit_code: None,
                args: Vec::new(),
                prerequisites,
                output_file: None,
                line_count: None,
                gradle_outcome: None,
                failure: Some(format!(
                    "Required KMP toolchain command '{command}' is unavailable."
                )),
            });
            continue;
        }
        let command = create_gradle_task_command(&target.task, &root)?;
        let mut args = command.args;
        args.push("--console=plain".into());
        let executed = match run_technology_command(&command.file, &args, &root, runner) {
            Ok(output) => output,
            Err(error) => {
                let message = error.to_string();
                let agent = match error {
                    TechnologyCommandError::Agent(agent) => Some(agent.failure_kind),
                    _ => None,
                };
                results.push(KmpTargetResult {
                    target: target.target.clone(),
                    task: target.task.clone(),
                    task_path,
                    status: KmpTestStatus::Failed,
                    exit_code: None,
                    args,
                    prerequisites,
                    output_file: None,
                    line_count: None,
                    gradle_outcome: None,
                    failure: Some(message.clone()),
                });
                outcome = KmpTestOutcome::ToolError;
                failure = Some(message);
                failure_kind = agent;
                break;
            }
        };
        let evidence = task_evidence(&executed, &task_path, &target.task);
        let (found, gradle_outcome, missing) = match evidence {
            Ok(evidence) => evidence,
            Err(message) => {
                results.push(result_record(
                    target,
                    task_path,
                    args,
                    &executed,
                    KmpTestStatus::Failed,
                    None,
                    Some(message.clone()),
                ));
                outcome = KmpTestOutcome::InvalidOutput;
                failure = Some(message);
                failure_kind = Some(AgentFailureKind::MalformedOutput);
                break;
            }
        };
        let mut record = result_record(
            target,
            task_path,
            args,
            &executed,
            KmpTestStatus::Executed,
            gradle_outcome,
            None,
        );
        record.prerequisites = prerequisites;
        if missing && executed.exit_code != 0 {
            record.status = KmpTestStatus::Unavailable;
            record.failure =
                Some("The selected test task is not registered in this Gradle project.".into());
        } else if executed.exit_code != 0 || gradle_outcome == Some(KmpTaskOutcome::Failed) {
            let message = format!(
                "Gradle test task {} failed (exit {}){}{}",
                target.task,
                executed.exit_code,
                process_diagnostics(None, None, Some(&executed.tail)),
                full_output_reference(
                    Some(&executed.output_file.to_string_lossy()),
                    Some(executed.line_count)
                )
            );
            record.status = KmpTestStatus::Failed;
            record.failure = Some(message.clone());
            outcome = KmpTestOutcome::Failed;
            failure_kind = Some(AgentFailureKind::TestFailure);
            failure = Some(failure.map_or(message.clone(), |old| format!("{old}; {message}")));
        } else if !found {
            let message = format!(
                "Gradle did not report an outcome for selected task {}{}",
                target.task,
                full_output_reference(
                    Some(&executed.output_file.to_string_lossy()),
                    Some(executed.line_count)
                )
            );
            record.status = KmpTestStatus::Failed;
            record.failure = Some(message.clone());
            outcome = KmpTestOutcome::InvalidOutput;
            failure = Some(message);
            failure_kind = Some(AgentFailureKind::MalformedOutput);
            results.push(record);
            break;
        } else if matches!(
            gradle_outcome,
            Some(
                KmpTaskOutcome::UpToDate
                    | KmpTaskOutcome::FromCache
                    | KmpTaskOutcome::Skipped
                    | KmpTaskOutcome::NoSource
            )
        ) {
            record.status = KmpTestStatus::Skipped;
        }
        results.push(record);
    }
    if outcome == KmpTestOutcome::Passed
        && !results.is_empty()
        && results
            .iter()
            .all(|result| result.status == KmpTestStatus::Unavailable)
    {
        outcome = KmpTestOutcome::NoAvailableTargets;
        failure = Some(
            "None of the caller-selected KMP test tasks is registered in this Gradle project."
                .into(),
        );
    }
    let source_stable = source_fingerprint == working_tree_fingerprint(&root)?;
    if !source_stable {
        outcome = KmpTestOutcome::SourceChanged;
        failure_kind = None;
        failure = Some(failure.map_or(
            "KMP target tests changed the source tree".into(),
            |message| format!("KMP target tests changed the source tree; {message}"),
        ));
    }
    Ok(KmpTestResult {
        targets: results,
        outcome,
        passed: outcome == KmpTestOutcome::Passed,
        source_fingerprint,
        source_stable,
        failure,
        failure_kind,
    })
}

pub fn run_kmp_target_tests_with_system_runner(
    root: &Path,
    targets: &[KmpTestTarget],
) -> Result<KmpTestResult, String> {
    run_kmp_target_tests(root, targets, &SystemCommandRunner)
}

fn read_output(output: &CommandOutput) -> Result<String, String> {
    let mut text = String::new();
    File::open(&output.output_file)
        .map_err(|error| error.to_string())?
        .take(MAX_PREREQUISITE_OUTPUT as u64)
        .read_to_string(&mut text)
        .map_err(|error| error.to_string())?;
    Ok(text)
}
fn truncate(text: &str, maximum: usize) -> String {
    text.chars().take(maximum).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn validates_unique_explicit_tasks_and_prerequisites() {
        let target = |name: &str, task: &str| KmpTestTarget {
            target: name.into(),
            task: task.into(),
            prerequisites: vec!["xcodebuild".into()],
        };
        assert!(validate_kmp_test_targets(&[target("iOS", ":shared:iosTest")]).is_ok());
        assert!(
            validate_kmp_test_targets(&[target("JVM", "allTests")])
                .unwrap_err()
                .contains("explicit per-target")
        );
        assert!(
            validate_kmp_test_targets(&[target("A", "jvmTest"), target("B", ":jvmTest")])
                .unwrap_err()
                .contains("unique")
        );
        let mut duplicate_prerequisite = target("iOS", "iosTest");
        duplicate_prerequisite
            .prerequisites
            .push("xcodebuild".into());
        assert!(
            validate_kmp_test_targets(&[duplicate_prerequisite])
                .unwrap_err()
                .contains("prerequisites")
        );
        assert!(validate_kmp_test_targets(&[target("bad", "jvmTest --offline")]).is_err());
    }

    #[test]
    fn parses_task_outcomes_and_missing_registration_from_bounded_log() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("gradle.log");
        fs::write(
            &path,
            "> Task :shared:iosTest FROM-CACHE\nTask ':shared:noTest' not found in project\n",
        )
        .unwrap();
        let output = CommandOutput {
            exit_code: 0,
            output_file: path.clone(),
            line_count: 2,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        };
        assert_eq!(
            task_evidence(&output, ":shared:iosTest", "iosTest").unwrap(),
            (true, Some(KmpTaskOutcome::FromCache), false)
        );
        assert_eq!(
            task_evidence(&output, ":shared:noTest", "noTest").unwrap(),
            (false, None, true)
        );
    }

    #[test]
    fn rejects_duplicate_labels_and_empty_targets() {
        let target = |name: &str, task: &str| KmpTestTarget {
            target: name.into(),
            task: task.into(),
            prerequisites: Vec::new(),
        };
        assert!(validate_kmp_test_targets(&[]).is_err());
        assert!(
            validate_kmp_test_targets(&[target("same", "jvmTest"), target("same", "jsTest")])
                .unwrap_err()
                .contains("unique")
        );
    }
}
