//! Safe Cargo command construction scoped to a repository workspace.

use std::path::{Path, PathBuf};

const PACKAGE_NAME_PATTERN_NOTE: &str =
    "packages must contain Cargo package names with no command-line flags";
const TARGET_PATTERN_NOTE: &str = "target must be a Rust target triple without command-line flags";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RustOperation {
    Check,
    Test,
    Fmt,
    Clippy,
}

impl RustOperation {
    fn as_str(self) -> &'static str {
        match self {
            Self::Check => "check",
            Self::Test => "test",
            Self::Fmt => "fmt",
            Self::Clippy => "clippy",
        }
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RustCommandOptions {
    pub workspace_path: Option<PathBuf>,
    pub packages: Option<Vec<String>>,
    pub target: Option<String>,
    pub all_targets: Option<bool>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustCommandScope {
    pub workspace_path: PathBuf,
    pub packages: Option<Vec<String>>,
    pub target: Option<String>,
    pub all_targets: Option<bool>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustCommand {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub scope: RustCommandScope,
}

fn valid_scope_name(value: &str) -> bool {
    let mut chars = value.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric())
        && chars.all(|character| character.is_ascii_alphanumeric() || "_.-".contains(character))
}

fn is_within(root: &Path, candidate: &Path) -> bool {
    candidate.strip_prefix(root).is_ok()
}

/// Builds a shell-free Cargo invocation after confining its workspace to the repository.
pub fn create_rust_command(
    operation: RustOperation,
    repository_path: &Path,
    options: RustCommandOptions,
) -> Result<RustCommand, String> {
    let root = repository_path
        .canonicalize()
        .map_err(|_| "Repository path is required for Cargo commands".to_owned())?;
    let workspace_input = options.workspace_path.unwrap_or_else(|| PathBuf::from("."));
    let workspace_text = workspace_input.to_string_lossy();
    if workspace_text.trim().is_empty() || workspace_input.is_absolute() {
        return Err("workspacePath must be a non-empty repository-relative directory".to_owned());
    }
    if workspace_input
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err("workspacePath must stay inside the repository".to_owned());
    }
    let requested_workspace = root.join(&workspace_input);
    if !is_within(&root, &requested_workspace) {
        return Err("workspacePath must stay inside the repository".to_owned());
    }
    let workspace = requested_workspace
        .canonicalize()
        .map_err(|_| "workspacePath must not resolve outside the repository".to_owned())?;
    if !is_within(&root, &workspace) {
        return Err("workspacePath must not resolve outside the repository".to_owned());
    }

    let packages = options.packages;
    if let Some(names) = &packages {
        if names.is_empty() || names.iter().any(|name| !valid_scope_name(name)) {
            return Err(PACKAGE_NAME_PATTERN_NOTE.to_owned());
        }
        let mut unique = names.clone();
        unique.sort();
        unique.dedup();
        if unique.len() != names.len() {
            return Err("packages must not contain duplicates".to_owned());
        }
    }
    if options
        .target
        .as_ref()
        .is_some_and(|target| !valid_scope_name(target))
    {
        return Err(TARGET_PATTERN_NOTE.to_owned());
    }
    let all_targets = options.all_targets.unwrap_or(true);
    let manifest = workspace.join("Cargo.toml");
    let mut args = vec![
        operation.as_str().to_owned(),
        "--manifest-path".to_owned(),
        manifest.to_string_lossy().into_owned(),
    ];
    if operation == RustOperation::Fmt {
        args.push("--check".to_owned());
        if let Some(names) = &packages {
            for name in names {
                args.extend(["--package".to_owned(), name.clone()]);
            }
        } else {
            args.push("--all".to_owned());
        }
    } else {
        if let Some(names) = &packages {
            for name in names {
                args.extend(["--package".to_owned(), name.clone()]);
            }
        } else {
            args.push("--workspace".to_owned());
        }
        if let Some(target) = &options.target {
            args.extend(["--target".to_owned(), target.clone()]);
        }
        if all_targets {
            args.push("--all-targets".to_owned());
        }
    }
    Ok(RustCommand {
        file: PathBuf::from("cargo"),
        args,
        scope: RustCommandScope {
            workspace_path: workspace_input,
            packages,
            target: (operation != RustOperation::Fmt)
                .then_some(options.target)
                .flatten(),
            all_targets: (operation != RustOperation::Fmt).then_some(all_targets),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn constructs_scoped_commands_and_rejects_flag_values() {
        let root = std::env::temp_dir().join(format!("rust-command-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("Cargo.toml"), "").unwrap();
        let command =
            create_rust_command(RustOperation::Check, &root, RustCommandOptions::default())
                .unwrap();
        assert_eq!(
            command.args,
            vec![
                "check".to_owned(),
                "--manifest-path".to_owned(),
                root.join("Cargo.toml").to_string_lossy().into_owned(),
                "--workspace".to_owned(),
                "--all-targets".to_owned()
            ]
        );
        assert!(
            create_rust_command(
                RustOperation::Test,
                &root,
                RustCommandOptions {
                    packages: Some(vec!["--workspace".into()]),
                    ..Default::default()
                }
            )
            .unwrap_err()
            .contains("package names")
        );
        assert!(
            create_rust_command(
                RustOperation::Clippy,
                &root,
                RustCommandOptions {
                    target: Some("--all-targets".into()),
                    ..Default::default()
                }
            )
            .unwrap_err()
            .contains("target triple")
        );
        fs::remove_dir_all(root).unwrap();
    }
}
