//! Safe .NET target selection and shell-free command construction.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DotnetOperation {
    Build,
    Test,
    Format,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DotnetCommand {
    pub file: String,
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DotnetTarget {
    pub repository_root: PathBuf,
    pub target_path: String,
    pub target: PathBuf,
    pub kind: DotnetTargetKind,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DotnetTargetKind {
    Solution,
    Project,
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
}
fn project(path: &Path) -> bool {
    matches!(
        extension(path).as_deref(),
        Some("csproj" | "fsproj" | "vbproj")
    )
}
fn solution(path: &Path) -> bool {
    matches!(extension(path).as_deref(), Some("sln" | "slnx"))
}
fn valid_target(path: &Path) -> bool {
    project(path) || solution(path)
}
fn within(root: &Path, candidate: &Path) -> bool {
    candidate.strip_prefix(root).is_ok()
}

/// Resolves a repository-relative solution or project, rejecting traversal and symlink escapes.
pub fn resolve_dotnet_target(
    repository: &Path,
    target_path: &Path,
) -> Result<DotnetTarget, String> {
    if repository.as_os_str().is_empty() || repository.to_string_lossy().trim().is_empty() {
        return Err("Repository path is required for .NET validation".into());
    }
    let root = repository
        .canonicalize()
        .map_err(|_| "Repository path could not be resolved".to_owned())?;
    if target_path.as_os_str().is_empty()
        || target_path.to_string_lossy().trim().is_empty()
        || target_path.is_absolute()
        || target_path.to_string_lossy().contains('\0')
        || !valid_target(target_path)
        || target_path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("targetPath must be a repository-relative .sln, .slnx, .csproj, .fsproj, or .vbproj file".into());
    }
    let candidate = root.join(target_path);
    if !within(&root, &candidate) {
        return Err("targetPath must stay inside the repository".into());
    }
    let target = candidate.canonicalize().map_err(|_| {
        "targetPath must resolve to a supported file inside the repository".to_owned()
    })?;
    if !within(&root, &target) || !target.is_file() || !valid_target(&target) {
        return Err("targetPath must resolve to a supported file inside the repository".into());
    }
    let relative = target
        .strip_prefix(&root)
        .map_err(|_| "targetPath must stay inside the repository".to_owned())?;
    let target_path = relative.to_string_lossy().replace('\\', "/");
    Ok(DotnetTarget {
        repository_root: root,
        target_path,
        kind: if solution(&target) {
            DotnetTargetKind::Solution
        } else {
            DotnetTargetKind::Project
        },
        target,
    })
}

fn validate_target(target: &str) -> Result<(), String> {
    if target.trim().is_empty() || target.starts_with('-') || target.contains('\0') {
        Err("A .NET solution or project target is required and must not be an option".into())
    } else {
        Ok(())
    }
}
fn validate_configuration(configuration: &str) -> Result<(), String> {
    if !valid_token(configuration, 64, false) {
        return Err("configuration must contain only letters, digits, _ or -".into());
    }
    Ok(())
}
fn valid_token(value: &str, max: usize, dot: bool) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-' || (dot && byte == b'.')
        })
}

pub fn create_dotnet_command(
    operation: DotnetOperation,
    target: &str,
    configuration: &str,
    filter: Option<&str>,
) -> Result<DotnetCommand, String> {
    validate_target(target)?;
    validate_configuration(configuration)?;
    if let Some(filter) = filter {
        if filter.trim().is_empty() || filter.len() > 2048 || filter.contains('\0') {
            return Err("testFilter must be non-empty, at most 2048 characters, and contain no NUL characters".into());
        }
        if operation != DotnetOperation::Test {
            return Err("testFilter is only valid for the test operation".into());
        }
    }
    let args = match operation {
        DotnetOperation::Build => vec![
            "build".into(),
            target.into(),
            "--configuration".into(),
            configuration.into(),
        ],
        DotnetOperation::Test => {
            let mut args = vec![
                "test".into(),
                target.into(),
                "--configuration".into(),
                configuration.into(),
            ];
            if let Some(value) = filter {
                args.extend(["--filter".into(), value.into()]);
            }
            args
        }
        DotnetOperation::Format => vec![
            "format".into(),
            target.into(),
            "--verify-no-changes".into(),
            "--no-restore".into(),
            "--verbosity".into(),
            "quiet".into(),
        ],
    };
    Ok(DotnetCommand {
        file: "dotnet".into(),
        args,
    })
}

pub fn create_dotnet_solution_list_command(solution_path: &str) -> Result<DotnetCommand, String> {
    if solution_path.trim().is_empty()
        || solution_path.starts_with('-')
        || solution_path.contains('\0')
        || !matches!(
            Path::new(solution_path)
                .extension()
                .and_then(|value| value.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("sln" | "slnx")
        )
    {
        return Err("dotnet sln list requires a solution file".into());
    }
    Ok(DotnetCommand {
        file: "dotnet".into(),
        args: vec!["sln".into(), solution_path.into(), "list".into()],
    })
}

pub fn create_dotnet_properties_command(
    project_path: &str,
    configuration: &str,
) -> Result<DotnetCommand, String> {
    if project_path.trim().is_empty()
        || project_path.starts_with('-')
        || project_path.contains('\0')
        || !project(Path::new(project_path))
    {
        return Err("MSBuild property query requires a supported project file".into());
    }
    validate_configuration(configuration)?;
    Ok(DotnetCommand {
        file: "dotnet".into(),
        args: vec![
            "msbuild".into(),
            project_path.into(),
            format!("-property:Configuration={configuration}"),
            "-getProperty:TargetFramework,TargetFrameworks".into(),
        ],
    })
}

/// Executes a constructed command through the injected shell-free runner.
pub fn run_dotnet_command(
    command: &DotnetCommand,
    cwd: &Path,
    timeout_ms: u64,
    runner: &dyn CommandRunner,
) -> Result<crate::command_output::CommandOutput, String> {
    if timeout_ms == 0 || timeout_ms > 300_000 {
        return Err(".NET command timeout must be between 1 and 300000 milliseconds".into());
    }
    runner
        .run(&CommandOutputOptions {
            file: PathBuf::from(&command.file),
            args: command.args.clone(),
            cwd: cwd.to_owned(),
            tail_lines: Some(20),
            timeout_ms: Some(timeout_ms),
            print_tail: false,
        })
        .map_err(|error| error.to_string())
}

pub fn run_dotnet_command_system(
    command: &DotnetCommand,
    cwd: &Path,
    timeout_ms: u64,
) -> Result<crate::command_output::CommandOutput, String> {
    run_dotnet_command(command, cwd, timeout_ms, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn command_arguments_are_separate_and_validated() {
        assert_eq!(
            create_dotnet_command(
                DotnetOperation::Test,
                "App.csproj",
                "Release",
                Some("FullyQualifiedName~A")
            )
            .unwrap()
            .args,
            vec![
                "test",
                "App.csproj",
                "--configuration",
                "Release",
                "--filter",
                "FullyQualifiedName~A"
            ]
        );
        assert!(
            create_dotnet_command(DotnetOperation::Build, "-bad.csproj", "Release", None).is_err()
        );
        assert!(
            create_dotnet_command(DotnetOperation::Test, "App.csproj", "Release", Some(" "))
                .is_err()
        );
        assert!(
            create_dotnet_command(DotnetOperation::Build, "App.csproj", "Release", Some("x"))
                .is_err()
        );
    }

    #[test]
    fn resolves_targets_without_following_escapes() {
        let root = tempdir().unwrap();
        fs::write(root.path().join("App.csproj"), "<Project/>").unwrap();
        assert_eq!(
            resolve_dotnet_target(root.path(), Path::new("App.csproj"))
                .unwrap()
                .kind,
            DotnetTargetKind::Project
        );
        assert!(resolve_dotnet_target(root.path(), Path::new("../App.csproj")).is_err());
        assert!(resolve_dotnet_target(root.path(), Path::new("missing.csproj")).is_err());
    }

    #[test]
    fn injected_runner_receives_expected_invocation() {
        let seen = std::cell::RefCell::new(None);
        let runner = |options: &CommandOutputOptions| {
            *seen.borrow_mut() = Some(options.clone());
            Ok(crate::command_output::CommandOutput {
                exit_code: 0,
                output_file: PathBuf::from("log"),
                line_count: 0,
                tail: vec![],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let command =
            create_dotnet_command(DotnetOperation::Build, "App.csproj", "Release", None).unwrap();
        run_dotnet_command(&command, Path::new("."), 10_000, &runner).unwrap();
        assert_eq!(seen.borrow().as_ref().unwrap().args, command.args);
    }
}
