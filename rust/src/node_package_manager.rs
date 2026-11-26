//! Explicit Node package-manager script execution and lockfile detection.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

pub const NODE_PACKAGE_MANAGERS: [NodePackageManager; 4] = [
    NodePackageManager::Npm,
    NodePackageManager::Pnpm,
    NodePackageManager::Yarn,
    NodePackageManager::Bun,
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NodePackageManager {
    Npm,
    Pnpm,
    Yarn,
    Bun,
}

impl NodePackageManager {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Npm => "npm",
            Self::Pnpm => "pnpm",
            Self::Yarn => "yarn",
            Self::Bun => "bun",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NodePackageScript {
    Test,
    Build,
    Lint,
}

impl NodePackageScript {
    fn as_str(self) -> &'static str {
        match self {
            Self::Test => "test",
            Self::Build => "build",
            Self::Lint => "lint",
        }
    }
}

#[derive(Clone, Debug)]
pub struct NodePackageManagerOptions {
    pub project_path: PathBuf,
    pub tail_lines: Option<usize>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PackageManagerDetection {
    Detected(NodePackageManager),
    Ambiguous,
    NotFound,
}

/// Selects a package manager from package.json's `packageManager` or a root lockfile.
/// Explicit package metadata wins; conflicting lockfiles are reported rather than guessed.
pub fn detect_node_package_manager(root: &Path) -> Result<PackageManagerDetection, String> {
    let manifest = root.join("package.json");
    match fs::read_to_string(manifest) {
        Ok(text) => {
            let json: Value = serde_json::from_str(&text)
                .map_err(|_| "Could not parse project package.json".to_owned())?;
            if let Some(value) = json.get("packageManager").and_then(Value::as_str) {
                let name = value.split('@').next().unwrap_or(value);
                return Ok(match name {
                    "npm" => PackageManagerDetection::Detected(NodePackageManager::Npm),
                    "pnpm" => PackageManagerDetection::Detected(NodePackageManager::Pnpm),
                    "yarn" => PackageManagerDetection::Detected(NodePackageManager::Yarn),
                    "bun" => PackageManagerDetection::Detected(NodePackageManager::Bun),
                    _ => return Err(format!("Unsupported Node package manager: {name}")),
                });
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err("Could not read project package.json".into()),
    }
    let mut found = Vec::new();
    for (manager, files) in [
        (
            NodePackageManager::Npm,
            &["package-lock.json", "npm-shrinkwrap.json"][..],
        ),
        (NodePackageManager::Pnpm, &["pnpm-lock.yaml"][..]),
        (NodePackageManager::Yarn, &["yarn.lock"][..]),
        (NodePackageManager::Bun, &["bun.lock", "bun.lockb"][..]),
    ] {
        if files.iter().any(|file| root.join(file).is_file()) {
            found.push(manager);
        }
    }
    Ok(match found.as_slice() {
        [manager] => PackageManagerDetection::Detected(*manager),
        [] => PackageManagerDetection::NotFound,
        _ => PackageManagerDetection::Ambiguous,
    })
}

fn command_for(manager: NodePackageManager, script: NodePackageScript) -> (PathBuf, Vec<String>) {
    if cfg!(windows) {
        let executable = if manager == NodePackageManager::Bun {
            "bun".to_owned()
        } else {
            format!("{}.cmd", manager.as_str())
        };
        let shell = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        (
            PathBuf::from(shell),
            vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{executable} run {}\"", script.as_str()),
            ],
        )
    } else {
        (
            PathBuf::from(manager.as_str()),
            vec!["run".into(), script.as_str().into()],
        )
    }
}

pub fn run_node_package_script(
    manager: NodePackageManager,
    script: NodePackageScript,
    options: &NodePackageManagerOptions,
    runner: &impl CommandRunner,
) -> Result<CommandOutput, String> {
    if options.project_path.as_os_str().is_empty()
        || options.project_path.to_string_lossy().trim().is_empty()
    {
        return Err("Project path is required".into());
    }
    let cwd = if options.project_path.is_absolute() {
        options.project_path.clone()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("Could not resolve project path: {error}"))?
            .join(&options.project_path)
    };
    let (file, args) = command_for(manager, script);
    runner
        .run(&CommandOutputOptions {
            file,
            args,
            cwd,
            tail_lines: options.tail_lines,
            timeout_ms: None,
            print_tail: false,
        })
        .map_err(|error| error.to_string())
}

pub fn run_node_package_script_system(
    manager: NodePackageManager,
    script: NodePackageScript,
    options: &NodePackageManagerOptions,
) -> Result<CommandOutput, String> {
    run_node_package_script(manager, script, options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn selects_explicit_commands_and_bounded_tail() {
        let calls = Mutex::new(Vec::new());
        let runner = |options: &CommandOutputOptions| {
            calls.lock().unwrap().push(options.clone());
            Ok(CommandOutput {
                exit_code: 0,
                output_file: "output.log".into(),
                line_count: 0,
                tail: Vec::new(),
                timed_out: false,
                launch_error_code: None,
            })
        };
        for manager in NODE_PACKAGE_MANAGERS {
            for script in [
                NodePackageScript::Test,
                NodePackageScript::Build,
                NodePackageScript::Lint,
            ] {
                run_node_package_script(
                    manager,
                    script,
                    &NodePackageManagerOptions {
                        project_path: ".".into(),
                        tail_lines: Some(7),
                    },
                    &runner,
                )
                .unwrap();
            }
        }
        let calls = calls.into_inner().unwrap();
        assert_eq!(calls.len(), 12);
        assert!(calls.iter().all(|call| call.tail_lines == Some(7)));
        #[cfg(not(windows))]
        {
            assert_eq!(calls[0].args, ["run", "test"]);
            assert_eq!(calls[0].file.as_path(), Path::new("npm"));
        }
        #[cfg(windows)]
        {
            assert_eq!(
                calls[0].file,
                PathBuf::from(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()))
            );
            assert_eq!(calls[0].args, ["/d", "/s", "/c", "\"npm.cmd run test\""]);
        }
    }

    #[test]
    fn detects_metadata_and_lockfiles_without_guessing_conflicts() {
        let root = std::env::temp_dir().join(format!("node-manager-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"packageManager":"pnpm@9.0.0"}"#,
        )
        .unwrap();
        assert_eq!(
            detect_node_package_manager(&root).unwrap(),
            PackageManagerDetection::Detected(NodePackageManager::Pnpm)
        );
        fs::remove_file(root.join("package.json")).unwrap();
        fs::write(root.join("yarn.lock"), "").unwrap();
        assert_eq!(
            detect_node_package_manager(&root).unwrap(),
            PackageManagerDetection::Detected(NodePackageManager::Yarn)
        );
        fs::write(root.join("package-lock.json"), "{}").unwrap();
        assert_eq!(
            detect_node_package_manager(&root).unwrap(),
            PackageManagerDetection::Ambiguous
        );
        fs::remove_dir_all(root).unwrap();
    }
}
