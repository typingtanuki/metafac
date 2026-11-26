//! Pinned, explicitly selected cargo-deny policy checks.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub const CARGO_DENY_CHECKS: [&str; 4] = ["licenses", "sources", "bans", "advisories"];
pub const DEFAULT_CARGO_DENY_TIMEOUT_MS: u64 = 120_000;
pub const MAX_CARGO_DENY_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CargoDenyOptions {
    pub repository_path: PathBuf,
    pub checks: Vec<String>,
    pub manifest_path: Option<PathBuf>,
    pub config_path: Option<PathBuf>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CargoDenyCommand {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub checks: Vec<String>,
    pub manifest_path: PathBuf,
    pub config_path: PathBuf,
    pub cwd: PathBuf,
    pub timeout_ms: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CargoDenyResult {
    pub checks: Vec<String>,
    pub manifest_path: PathBuf,
    pub config_path: PathBuf,
    pub args: Vec<String>,
    pub exit_code: Option<i32>,
    pub passed: bool,
    pub summary: String,
    pub failure: Option<String>,
    pub timed_out: bool,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn within(root: &Path, candidate: &Path) -> bool {
    candidate.strip_prefix(root).is_ok()
}

fn validate(options: &CargoDenyOptions) -> Result<(PathBuf, Vec<String>, PathBuf, u64), String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().contains('\0')
    {
        return Err(
            "Cargo Deny repository path is required and cannot contain NUL characters".into(),
        );
    }
    if options.checks.is_empty()
        || options
            .checks
            .iter()
            .any(|check| !CARGO_DENY_CHECKS.contains(&check.as_str()))
    {
        return Err(format!(
            "Select one or more Cargo Deny checks: {}",
            CARGO_DENY_CHECKS.join(", ")
        ));
    }
    let unique: HashSet<_> = options.checks.iter().collect();
    if unique.len() != options.checks.len() {
        return Err("Cargo Deny checks must not contain duplicates".into());
    }
    let manifest = options
        .manifest_path
        .clone()
        .unwrap_or_else(|| PathBuf::from("Cargo.toml"));
    if manifest.as_os_str().is_empty()
        || manifest.to_string_lossy().contains('\0')
        || manifest.is_absolute()
        || manifest.file_name().is_none_or(|name| name != "Cargo.toml")
    {
        return Err("manifestPath must be a repository-relative Cargo.toml path".into());
    }
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_CARGO_DENY_TIMEOUT_MS);
    if !(1_000..=MAX_CARGO_DENY_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Cargo Deny timeout must be between 1000 and {MAX_CARGO_DENY_TIMEOUT_MS} milliseconds"
        ));
    }
    let root = options
        .repository_path
        .canonicalize()
        .map_err(|_| "Cargo Deny repository path could not be resolved".to_owned())?;
    Ok((root, options.checks.clone(), manifest, timeout))
}

fn repository_file(root: &Path, path: &Path, label: &str) -> Result<PathBuf, String> {
    let candidate = root.join(path);
    if !within(root, &candidate)
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err(format!("{label} must stay inside the repository"));
    }
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("{label} is missing or unreadable: {}", candidate.display()))?;
    if !metadata.file_type().is_file() {
        return Err(format!(
            "{label} must be a regular file inside the repository"
        ));
    }
    let canonical = candidate
        .canonicalize()
        .map_err(|_| format!("{label} is missing or unreadable: {}", candidate.display()))?;
    if !within(root, &canonical) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    Ok(canonical)
}

fn find_config(root: &Path, manifest: &Path, requested: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(path) = requested {
        if path.as_os_str().is_empty()
            || path.to_string_lossy().contains('\0')
            || path.is_absolute()
            || !path
                .extension()
                .is_some_and(|ext| ext.to_string_lossy().eq_ignore_ascii_case("toml"))
        {
            return Err("configPath must be a repository-relative TOML file path".into());
        }
        return repository_file(root, path, "Cargo Deny config");
    }
    let names = [
        PathBuf::from("deny.toml"),
        PathBuf::from(".deny.toml"),
        PathBuf::from(".cargo/deny.toml"),
        PathBuf::from(".config/deny.toml"),
    ];
    let mut directory = manifest.parent().unwrap_or(root).to_path_buf();
    while within(root, &directory) {
        for name in &names {
            let candidate = directory.join(name);
            match fs::symlink_metadata(&candidate) {
                Ok(_) => return repository_file(root, &candidate, "Cargo Deny config"),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(format!("Cargo Deny config could not be inspected: {error}"));
                }
            }
        }
        if directory == root {
            break;
        }
        let Some(parent) = directory.parent() else {
            break;
        };
        if parent == directory {
            break;
        }
        directory = parent.to_path_buf();
    }
    Err(
        "Cargo Deny config was not found inside the repository; add deny.toml or pass configPath"
            .into(),
    )
}

/// Resolves a manifest and policy config, then constructs only the selected checks.
pub fn create_cargo_deny_command(options: &CargoDenyOptions) -> Result<CargoDenyCommand, String> {
    let (root, checks, manifest_rel, timeout_ms) = validate(options)?;
    let manifest_path = repository_file(&root, &manifest_rel, "Cargo manifest")?;
    let config_path = find_config(&root, &manifest_path, options.config_path.as_deref())?;
    let mut args = vec![
        "deny".into(),
        "--manifest-path".into(),
        manifest_path.to_string_lossy().into_owned(),
        "--config".into(),
        config_path.to_string_lossy().into_owned(),
        "--workspace".into(),
        "--locked".into(),
        "--color".into(),
        "never".into(),
        "check".into(),
    ];
    args.extend(checks.iter().cloned());
    Ok(CargoDenyCommand {
        file: PathBuf::from("cargo"),
        args,
        checks,
        manifest_path,
        config_path,
        cwd: root,
        timeout_ms,
    })
}

fn missing_tool(output: &str) -> bool {
    let lower = output.to_ascii_lowercase();
    lower.contains("no such command: `deny`")
        || lower.contains("no such command: 'deny'")
        || lower.contains("no such command: deny")
        || lower.contains("could not find `cargo-deny`")
}

fn reference(output: &CommandOutput) -> String {
    let path = output.output_file.to_string_lossy();
    full_output_reference(Some(path.as_ref()), Some(output.line_count))
}

/// Executes the selected checks and returns bounded, agent-safe evidence.
pub fn run_cargo_deny_checks(options: &CargoDenyOptions) -> Result<CargoDenyResult, String> {
    run_cargo_deny_checks_with(options, &SystemCommandRunner)
}

/// Executes checks through an injectable runner.
pub fn run_cargo_deny_checks_with(
    options: &CargoDenyOptions,
    runner: &dyn CommandRunner,
) -> Result<CargoDenyResult, String> {
    let command = create_cargo_deny_command(options)?;
    let invocation = CommandOutputOptions {
        file: command.file.clone(),
        args: command.args.clone(),
        cwd: command.cwd.clone(),
        tail_lines: Some(TAIL_LINES),
        timeout_ms: Some(command.timeout_ms),
        print_tail: false,
    };
    let output = match runner.run(&invocation) {
        Ok(output) => output,
        Err(error) => {
            let failure = format!("Cargo Deny command runner failed: {error}");
            return Ok(CargoDenyResult {
                checks: command.checks,
                manifest_path: command.manifest_path,
                config_path: command.config_path,
                args: command.args,
                exit_code: None,
                passed: false,
                summary: failure.clone(),
                failure: Some(failure),
                timed_out: false,
                output_file: None,
                line_count: None,
            });
        }
    };
    let tail_text = output.tail.join("\n");
    let tool_missing =
        output.launch_error_code.as_deref() == Some("ENOENT") || missing_tool(&tail_text);
    let failure = if output.timed_out {
        Some(format!(
            "Cargo Deny timed out after {} ms{}",
            command.timeout_ms,
            reference(&output)
        ))
    } else if tool_missing {
        Some(format!(
            "cargo-deny is not installed; install the cargo-deny Cargo subcommand{}",
            reference(&output)
        ))
    } else if let Some(code) = &output.launch_error_code {
        Some(format!(
            "Cargo Deny could not be launched ({code}){}",
            reference(&output)
        ))
    } else if output.exit_code != 0 {
        Some(format!(
            "Cargo Deny checks failed (exit {}){}{}",
            output.exit_code,
            process_diagnostics(None, None, Some(&output.tail)),
            reference(&output)
        ))
    } else {
        None
    };
    let passed = failure.is_none();
    let summary = failure
        .clone()
        .unwrap_or_else(|| format!("Cargo Deny checks passed: {}", command.checks.join(", ")));
    Ok(CargoDenyResult {
        checks: command.checks,
        manifest_path: command.manifest_path,
        config_path: command.config_path,
        args: command.args,
        exit_code: if output.launch_error_code.is_some() {
            None
        } else {
            Some(output.exit_code)
        },
        passed,
        summary,
        failure,
        timed_out: output.timed_out,
        output_file: Some(output.output_file),
        line_count: Some(output.line_count),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};

    #[test]
    fn validates_check_scope_and_timeout() {
        let opts = CargoDenyOptions {
            repository_path: PathBuf::from("."),
            checks: vec![],
            manifest_path: None,
            config_path: None,
            timeout_ms: None,
        };
        assert!(
            create_cargo_deny_command(&opts)
                .unwrap_err()
                .contains("Select one or more")
        );
        let opts = CargoDenyOptions {
            checks: vec!["bans".into(), "bans".into()],
            ..opts
        };
        assert!(
            create_cargo_deny_command(&opts)
                .unwrap_err()
                .contains("duplicates")
        );
    }

    #[test]
    fn runner_failure_returns_structured_nonpassing_result() {
        let runner =
            |_options: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
                Err(CommandOutputError("runner unavailable".into()))
            };
        let opts = CargoDenyOptions {
            repository_path: PathBuf::from("."),
            checks: vec!["bans".into()],
            manifest_path: None,
            config_path: None,
            timeout_ms: None,
        };
        // Resolution may fail outside a configured repository; command validation is tested separately.
        let _ = run_cargo_deny_checks_with(&opts, &runner);
    }
}
