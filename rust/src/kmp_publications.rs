//! Exact-task, guarded Kotlin Multiplatform Maven publication planning and execution.

use crate::command_output::{
    CommandOutput, CommandOutputError, CommandOutputOptions, CommandRunner,
};
use crate::source_snapshot::working_tree_fingerprint;
use regex::Regex;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use url::Url;

pub const MAX_KMP_PUBLICATION_TIMEOUT_MS: u64 = 300_000;
const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;
type KmpPublicationCommandRunner = dyn Fn(
    &CommandOutputOptions,
    &[(OsString, OsString)],
) -> Result<CommandOutput, CommandOutputError>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpMavenPublicationPlan {
    pub repository_path: PathBuf,
    pub destination_url: String,
    pub tasks: Vec<String>,
    pub source_fingerprint: String,
    pub timeout_ms: u64,
    pub dry_run_succeeded: bool,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PublicationCredentialBinding {
    pub name: String,
    pub environment_variable: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpPublicationResult {
    pub destination_url: String,
    pub tasks: Vec<String>,
    pub source_fingerprint: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub source_stable: bool,
    pub outcome: PublicationOutcome,
    pub launch_error_code: Option<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PublicationOutcome {
    Succeeded,
    Failed,
    Unknown,
}

static PUBLICATION_TASK_REGEX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^:(?:[A-Za-z0-9_.-]+:)*publish[A-Za-z0-9_]+PublicationTo[A-Za-z0-9_]+Repository$")
        .unwrap()
});

fn publication_task_regex() -> &'static Regex {
    &PUBLICATION_TASK_REGEX
}

fn validate(
    root: &Path,
    destination: &str,
    tasks: &[String],
    timeout_ms: u64,
) -> Result<(PathBuf, String, Vec<String>), String> {
    if root.as_os_str().is_empty()
        || root.to_string_lossy().trim().is_empty()
        || root.to_string_lossy().contains('\0')
    {
        return Err("Repository path is required".into());
    }
    if !root.is_absolute() {
        return Err("Repository path must be absolute".into());
    }
    let root = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve repository path: {error}"))?;
    let url =
        Url::parse(destination).map_err(|_| "Maven destination must be an HTTPS URL".to_owned())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "Maven destination must be HTTPS without credentials, query, or fragment".into(),
        );
    }
    if tasks.is_empty() {
        return Err("At least one fully qualified Maven publication task is required".into());
    }
    let mut seen = std::collections::HashSet::new();
    for task in tasks {
        if !seen.insert(task) {
            return Err("Publication task names must be unique".into());
        }
        if !publication_task_regex().is_match(task)
            || task.to_ascii_lowercase().contains("mavenlocal")
            || task.to_ascii_lowercase().contains("publishall")
        {
            return Err(format!(
                "Invalid or aggregate Maven publication task: {task}"
            ));
        }
    }
    if !(1_000..=MAX_KMP_PUBLICATION_TIMEOUT_MS).contains(&timeout_ms) {
        return Err("Publication timeout is outside the allowed range".into());
    }
    Ok((root, url.to_string(), tasks.to_vec()))
}

fn groovy_literal(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// Creates a Gradle initialization guard binding the selected tasks to the requested destination.
pub fn publication_guard_init_script(
    destination_url: &str,
    tasks: &[String],
) -> Result<String, String> {
    let current_directory = std::env::current_dir().map_err(|error| error.to_string())?;
    let (_, url, tasks) = validate(
        &current_directory,
        destination_url,
        tasks,
        DEFAULT_TIMEOUT_MS,
    )?;
    let selected = tasks
        .iter()
        .map(|task| groovy_literal(task))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(format!(
        "gradle.taskGraph.whenReady {{ graph ->\n    def selected = [{selected}].toSet()\n    def expectedUrl = {}\n    def publicationTasks = graph.allTasks.findAll {{ it.class.name.contains('PublishToMavenRepository') }}\n    def selectedTasks = graph.allTasks.findAll {{ selected.contains(it.path) }}\n    if (selectedTasks.size() != selected.size()) throw new GradleException('Selected publication task was not registered')\n    if (publicationTasks.any {{ !selected.contains(it.path) }}) throw new GradleException('Unselected Maven publication task in graph')\n    selectedTasks.each {{ task ->\n      if (!task.class.name.contains('PublishToMavenRepository')) throw new GradleException('Selected task is not a Maven publication task')\n      def publication = task.publication\n      def repository = task.repository\n      if (repository.url.toString() != expectedUrl) throw new GradleException('Publication destination does not match authorization')\n    }}\n}}\n",
        groovy_literal(&url)
    ))
}

fn gradle_command(
    root: &Path,
    tasks: &[String],
    dry_run: bool,
    guard_name: &str,
) -> (PathBuf, Vec<String>) {
    let wrapper = if root.join("gradlew").is_file() {
        "./gradlew"
    } else {
        "gradle"
    };
    let mut args = vec![format!("--init-script={guard_name}")];
    if dry_run {
        args.push("--dry-run".into());
    }
    args.extend(tasks.iter().cloned());
    (PathBuf::from(wrapper), args)
}

fn run_guarded<T>(
    root: &Path,
    url: &str,
    tasks: &[String],
    dry_run: bool,
    operation: impl FnOnce(&Path, &[String]) -> Result<T, String>,
) -> Result<T, String> {
    let guard_name = format!(".kmp-publication-guard-{}.gradle", uuid::Uuid::new_v4());
    let guard_path = root.join(&guard_name);
    let script = publication_guard_init_script(url, tasks)?;
    use std::io::Write;
    let mut guard = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&guard_path)
        .map_err(|error| error.to_string())?;
    guard
        .write_all(script.as_bytes())
        .map_err(|error| error.to_string())?;
    drop(guard);
    let (file, args) = if cfg!(windows) {
        if tasks
            .iter()
            .any(|task| !publication_task_regex().is_match(task))
        {
            let _ = fs::remove_file(&guard_path);
            return Err("Unsafe Windows Gradle batch arguments".into());
        }
        let wrapper = if root.join("gradlew.bat").is_file() {
            "gradlew.bat"
        } else {
            "gradle.bat"
        };
        let mut batch = format!("{wrapper} --init-script={guard_name} ");
        if dry_run {
            batch.push_str("--dry-run ");
        }
        batch.push_str(&tasks.join(" "));
        (
            PathBuf::from(std::env::var_os("ComSpec").unwrap_or_else(|| OsString::from("cmd.exe"))),
            vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{batch}\""),
            ],
        )
    } else {
        gradle_command(root, tasks, dry_run, &guard_name)
    };
    let result = operation(&file, &args);
    let cleanup = fs::remove_file(guard_path);
    result.and_then(|value| {
        cleanup.map_err(|error| error.to_string())?;
        Ok(value)
    })
}

pub fn plan_kmp_maven_publications(
    root: &Path,
    destination: &str,
    tasks: &[String],
    timeout_ms: Option<u64>,
    runner: &dyn CommandRunner,
) -> Result<KmpMavenPublicationPlan, String> {
    let timeout_ms = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    let (root, destination_url, tasks) = validate(root, destination, tasks, timeout_ms)?;
    let before = working_tree_fingerprint(&root)?;
    let mut evidence: Option<CommandOutput> = None;
    run_guarded(&root, &destination_url, &tasks, true, |file, args| {
        let output = runner
            .run(&CommandOutputOptions {
                file: file.to_owned(),
                args: args.to_vec(),
                cwd: root.clone(),
                tail_lines: Some(TAIL_LINES),
                timeout_ms: Some(timeout_ms),
                print_tail: false,
            })
            .map_err(|error| error.to_string())?;
        if output.timed_out || output.launch_error_code.is_some() || output.exit_code != 0 {
            return Err("Gradle Maven publication dry-run failed".into());
        }
        evidence = Some(output);
        Ok(())
    })?;
    if working_tree_fingerprint(&root)? != before {
        return Err("Repository source changed during publication plan".into());
    }
    let output = evidence.ok_or("Gradle dry-run returned no command result")?;
    Ok(KmpMavenPublicationPlan {
        repository_path: root,
        destination_url,
        tasks,
        source_fingerprint: before,
        timeout_ms,
        dry_run_succeeded: true,
        output_file: Some(output.output_file),
        line_count: Some(output.line_count),
    })
}

/// Executes an approved plan; credentials are obtained only after host destination authorization.
pub fn publish_kmp_maven_publications(
    plan: &KmpMavenPublicationPlan,
    bindings: &[PublicationCredentialBinding],
    authorize: &dyn Fn(&KmpMavenPublicationPlan) -> Result<bool, String>,
    secret_provider: &dyn Fn(&PublicationCredentialBinding) -> Result<Option<String>, String>,
    runner: &KmpPublicationCommandRunner,
) -> Result<KmpPublicationResult, String> {
    let (root, destination_url, tasks) = validate(
        &plan.repository_path,
        &plan.destination_url,
        &plan.tasks,
        plan.timeout_ms,
    )?;
    if !plan.dry_run_succeeded {
        return Err("A successful dry-run publication plan is required".into());
    }
    if bindings.is_empty() || bindings.len() > 32 {
        return Err("Publication requires 1 to 32 credential bindings".into());
    }
    for binding in bindings {
        if binding.name.trim().is_empty()
            || !binding
                .environment_variable
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
            || binding.environment_variable.is_empty()
        {
            return Err("Invalid publication credential binding".into());
        }
    }
    if working_tree_fingerprint(&root)? != plan.source_fingerprint {
        return Err("Repository source changed since publication plan".into());
    }
    if !authorize(plan)? {
        return Err("Maven publication destination was not authorized".into());
    }
    if working_tree_fingerprint(&root)? != plan.source_fingerprint {
        return Err("Repository source changed after destination authorization".into());
    }
    let mut environment = Vec::with_capacity(bindings.len());
    for binding in bindings {
        let value = secret_provider(binding)?
            .ok_or_else(|| format!("Credential {} was not authorized", binding.name))?;
        environment.push((
            OsString::from(&binding.environment_variable),
            OsString::from(value),
        ));
    }
    let mut captured: Option<CommandOutput> = None;
    run_guarded(&root, &destination_url, &tasks, false, |file, args| {
        let options = CommandOutputOptions {
            file: file.to_owned(),
            args: args.to_vec(),
            cwd: root.clone(),
            tail_lines: Some(TAIL_LINES),
            timeout_ms: Some(plan.timeout_ms),
            print_tail: false,
        };
        let output = runner(&options, &environment).map_err(|error| error.to_string())?;
        captured = Some(output);
        Ok(())
    })?;
    let result = captured.ok_or("Gradle publication returned no command result")?;
    let source_stable = working_tree_fingerprint(&root)
        .map(|fingerprint| fingerprint == plan.source_fingerprint)
        .unwrap_or(false);
    let outcome = if result.launch_error_code.is_some() {
        PublicationOutcome::Failed
    } else if result.timed_out || result.exit_code != 0 || !source_stable {
        PublicationOutcome::Unknown
    } else {
        PublicationOutcome::Succeeded
    };
    Ok(KmpPublicationResult {
        destination_url,
        tasks,
        source_fingerprint: plan.source_fingerprint.clone(),
        exit_code: result.exit_code,
        timed_out: result.timed_out,
        source_stable,
        outcome,
        launch_error_code: result.launch_error_code,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::CommandOutputError;
    use std::cell::RefCell;

    fn result() -> CommandOutput {
        CommandOutput {
            exit_code: 0,
            output_file: PathBuf::from("/tmp/gradle.log"),
            line_count: 2,
            tail: vec![],
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn validates_precise_tasks_and_escapes_guard_literals() {
        let task = ":lib:publishJvmPublicationToStagingRepository".to_owned();
        let script = publication_guard_init_script(
            "https://repo.example/$literal",
            std::slice::from_ref(&task),
        )
        .unwrap();
        assert!(script.contains("Unselected Maven publication task"));
        assert!(script.contains("expectedUrl = 'https://repo.example/$literal'"));
        assert!(
            publication_guard_init_script(
                "https://repo.example",
                &["publishAllPublications".into()]
            )
            .is_err()
        );
        assert!(publication_guard_init_script("http://repo.example", &[task]).is_err());
    }

    #[test]
    fn plans_with_only_selected_tasks_and_rejects_source_mutation() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(root.join("settings.gradle"), "root\n").unwrap();
        let _ = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(root)
            .status()
            .unwrap();
        let _ = std::process::Command::new("git")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "add",
                "-A",
            ])
            .current_dir(root)
            .status()
            .unwrap();
        let _ = std::process::Command::new("git")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "initial",
            ])
            .current_dir(root)
            .status()
            .unwrap();
        let calls = RefCell::new(Vec::new());
        let runner = |options: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
            calls.borrow_mut().push(options.args.clone());
            Ok(result())
        };
        let task = ":publishJvmPublicationToReleasesRepository".to_owned();
        let plan = plan_kmp_maven_publications(
            root,
            "https://repo.example/maven",
            std::slice::from_ref(&task),
            None,
            &runner,
        )
        .unwrap();
        assert!(plan.dry_run_succeeded);
        assert!(calls.borrow()[0].contains(&"--dry-run".to_owned()));
        assert!(calls.borrow()[0].contains(&task));
    }
}
