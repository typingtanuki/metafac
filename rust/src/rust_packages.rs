//! Explicitly selected Cargo package listing and archive verification.

use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_TIMEOUT_MS: u64 = 600_000;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_PACKAGES: usize = 64;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustPackageOptions {
    pub repository_path: PathBuf,
    pub workspace_path: Option<PathBuf>,
    pub packages: Vec<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustPackageFileResult {
    pub name: String,
    pub version: String,
    pub manifest_path: String,
    pub manifest_sha256: String,
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustPackageListResult {
    pub workspace_path: PathBuf,
    pub packages: Vec<RustPackageFileResult>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustPackageArtifactResult {
    pub name: String,
    pub version: String,
    pub manifest_path: String,
    pub manifest_sha256: String,
    pub artifact_name: String,
    pub artifact_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RustPackageVerificationResult {
    pub workspace_path: PathBuf,
    pub packages: Vec<RustPackageArtifactResult>,
    pub passed: bool,
    pub provenance: &'static str,
    pub summary: String,
}

#[derive(Clone)]
struct SelectedPackage {
    name: String,
    version: String,
    manifest_path: PathBuf,
    relative_manifest: String,
}
struct Prepared {
    root: PathBuf,
    workspace_path: PathBuf,
    workspace_manifest: PathBuf,
    selected: Vec<SelectedPackage>,
    deadline: Instant,
}

fn sha256_file(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut file =
        fs::File::open(path).map_err(|_| "Cargo package file could not be read".to_owned())?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Cargo package file could not be read".to_owned())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn run_selected(
    runner: &dyn CapturedCommandRunner,
    args: Vec<String>,
    cwd: &Path,
    deadline: Instant,
    failure_message: &str,
) -> Result<String, String> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err("Cargo package operation timed out".to_owned());
    }
    let timeout_ms = remaining.as_millis().clamp(1, u128::from(u64::MAX)) as u64;
    let options = CapturedCommandOptions {
        file: PathBuf::from("cargo"),
        args,
        cwd: cwd.to_path_buf(),
        timeout_ms,
        max_output_bytes: MAX_OUTPUT_BYTES,
        capture_tail: false,
    };
    let output = runner
        .run(&options)
        .map_err(|_| "Cargo package operation could not be executed".to_owned())?;
    if output.launch_error_code.is_some() {
        return Err("Cargo is not installed".to_owned());
    }
    if output.exit_code != 0 {
        return Err(failure_message.to_owned());
    }
    Ok(output.stdout)
}

fn prepare(
    options: &RustPackageOptions,
    runner: &dyn CapturedCommandRunner,
    deadline: Instant,
) -> Result<Prepared, String> {
    if options.packages.is_empty() || options.packages.len() > MAX_PACKAGES {
        return Err("packages must explicitly select 1 to 64 workspace crate names".to_owned());
    }
    let mut names = HashSet::new();
    if options.packages.iter().any(|name| {
        name.is_empty()
            || !name
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric())
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
            || !names.insert(name)
    }) {
        return Err("repository, workspacePath, or package selection is invalid".to_owned());
    }
    let root = options
        .repository_path
        .canonicalize()
        .map_err(|_| "repository, workspacePath, or package selection is invalid".to_owned())?;
    let workspace_rel = options
        .workspace_path
        .clone()
        .unwrap_or_else(|| PathBuf::from("."));
    if workspace_rel.as_os_str().is_empty() || workspace_rel.is_absolute() {
        return Err("repository, workspacePath, or package selection is invalid".to_owned());
    }
    let workspace_candidate = root.join(&workspace_rel);
    if !workspace_candidate.starts_with(&root) {
        return Err("repository, workspacePath, or package selection is invalid".to_owned());
    }
    let workspace = workspace_candidate
        .canonicalize()
        .map_err(|_| "repository, workspacePath, or package selection is invalid".to_owned())?;
    if !workspace.starts_with(&root) {
        return Err("repository, workspacePath, or package selection is invalid".to_owned());
    }
    let manifest = workspace.join("Cargo.toml");
    let metadata = run_selected(
        runner,
        vec![
            "metadata".into(),
            "--format-version=1".into(),
            "--no-deps".into(),
            "--locked".into(),
            "--manifest-path".into(),
            manifest.to_string_lossy().into_owned(),
        ],
        &root,
        deadline,
        "Cargo workspace metadata could not be inspected",
    )?;
    let parsed: Value = serde_json::from_str(&metadata)
        .map_err(|_| "Cargo returned invalid workspace metadata".to_owned())?;
    let packages = parsed
        .get("packages")
        .and_then(Value::as_array)
        .ok_or_else(|| "Cargo returned unsupported workspace metadata".to_owned())?;
    let members = parsed
        .get("workspace_members")
        .and_then(Value::as_array)
        .ok_or_else(|| "Cargo returned unsupported workspace metadata".to_owned())?;
    if packages.iter().any(|pkg| {
        !pkg.get("name").is_some_and(Value::is_string)
            || !pkg.get("version").is_some_and(Value::is_string)
            || !pkg.get("id").is_some_and(Value::is_string)
            || !pkg.get("manifest_path").is_some_and(Value::is_string)
    }) {
        return Err("Cargo returned unsupported workspace metadata".to_owned());
    }
    let member_ids: HashSet<&str> = members.iter().filter_map(Value::as_str).collect();
    let mut selected = Vec::with_capacity(options.packages.len());
    for name in &options.packages {
        let matches: Vec<_> = packages
            .iter()
            .filter(|pkg| {
                pkg.get("name").and_then(Value::as_str) == Some(name.as_str())
                    && pkg
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|id| member_ids.contains(id))
            })
            .collect();
        if matches.len() != 1 {
            return Err(format!(
                "Selected Cargo package '{name}' is not a unique workspace member"
            ));
        }
        let pkg = matches[0];
        let version = pkg
            .get("version")
            .and_then(Value::as_str)
            .ok_or_else(|| "Cargo returned unsupported workspace metadata".to_owned())?;
        let manifest_path = Path::new(pkg.get("manifest_path").and_then(Value::as_str).unwrap())
            .canonicalize()
            .map_err(|_| "Cargo package manifest could not be resolved".to_owned())?;
        if !manifest_path.starts_with(&root) {
            return Err("Cargo package manifest resolves outside the repository".to_owned());
        }
        let relative_manifest = manifest_path
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        selected.push(SelectedPackage {
            name: name.clone(),
            version: version.to_owned(),
            manifest_path,
            relative_manifest,
        });
    }
    Ok(Prepared {
        root,
        workspace_path: workspace_rel,
        workspace_manifest: manifest,
        selected,
        deadline,
    })
}

fn package_timeout(options: &RustPackageOptions) -> Result<u64, String> {
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if timeout == 0 || timeout > MAX_TIMEOUT_MS {
        return Err("timeoutMs must be an integer between 1 and 600000".to_owned());
    }
    Ok(timeout)
}

fn safe_files(stdout: &str) -> Result<Vec<String>, String> {
    let mut files = Vec::new();
    for raw in stdout.lines().filter(|line| !line.is_empty()) {
        let file = raw.replace('\\', "/");
        let path = Path::new(&file);
        if path.is_absolute()
            || file.starts_with('/')
            || (file.as_bytes().get(1) == Some(&b':')
                && file.as_bytes().first().is_some_and(u8::is_ascii_alphabetic))
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err("Cargo returned an invalid package file listing".to_owned());
        }
        files.push(file);
        if files.len() > 100_000 {
            return Err("Cargo returned an invalid package file listing".to_owned());
        }
    }
    if files.is_empty() {
        return Err("Cargo returned an invalid package file listing".to_owned());
    }
    files.sort();
    files.dedup();
    Ok(files)
}

pub fn list_rust_package_files(
    options: &RustPackageOptions,
) -> Result<RustPackageListResult, String> {
    list_rust_package_files_with(options, &SystemCapturedCommandRunner)
}

/// Lists selected package files through an injectable Cargo runner.
pub fn list_rust_package_files_with(
    options: &RustPackageOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<RustPackageListResult, String> {
    let timeout = package_timeout(options)?;
    let deadline = Instant::now() + Duration::from_millis(timeout);
    let prepared = prepare(options, runner, deadline)?;
    let mut result = Vec::with_capacity(prepared.selected.len());
    for package in prepared.selected {
        let digest = sha256_file(&package.manifest_path)?;
        let output = run_selected(
            runner,
            vec![
                "package".into(),
                "--list".into(),
                "--locked".into(),
                "--manifest-path".into(),
                prepared.workspace_manifest.to_string_lossy().into_owned(),
                "--package".into(),
                package.name.clone(),
                "--color".into(),
                "never".into(),
            ],
            &prepared.root,
            prepared.deadline,
            "Cargo package operation failed; raw output may contain private paths",
        )?;
        if sha256_file(&package.manifest_path)? != digest {
            return Err("Cargo package manifest changed during file listing".to_owned());
        }
        result.push(RustPackageFileResult {
            name: package.name,
            version: package.version,
            manifest_path: package.relative_manifest,
            manifest_sha256: digest,
            files: safe_files(&output)?,
        });
    }
    Ok(RustPackageListResult {
        workspace_path: prepared.workspace_path,
        packages: result,
    })
}

pub fn verify_rust_packages(
    options: &RustPackageOptions,
) -> Result<RustPackageVerificationResult, String> {
    verify_rust_packages_with(options, &SystemCapturedCommandRunner)
}

/// Builds and verifies selected package archives through an injectable runner.
pub fn verify_rust_packages_with(
    options: &RustPackageOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<RustPackageVerificationResult, String> {
    let timeout = package_timeout(options)?;
    let deadline = Instant::now() + Duration::from_millis(timeout);
    let prepared = prepare(options, runner, deadline)?;
    let mut result = Vec::with_capacity(prepared.selected.len());
    for package in prepared.selected {
        let manifest_sha256 = sha256_file(&package.manifest_path)?;
        let temp = tempfile::Builder::new()
            .prefix("metafac-cargo-package-")
            .tempdir()
            .map_err(|_| "Cargo package temporary directory could not be created".to_owned())?;
        let target_dir = temp.path().join("target");
        run_selected(
            runner,
            vec![
                "package".into(),
                "--locked".into(),
                "--manifest-path".into(),
                prepared.workspace_manifest.to_string_lossy().into_owned(),
                "--package".into(),
                package.name.clone(),
                "--target-dir".into(),
                target_dir.to_string_lossy().into_owned(),
            ],
            &prepared.root,
            prepared.deadline,
            "Cargo package operation failed; raw output may contain private paths",
        )?;
        if sha256_file(&package.manifest_path)? != manifest_sha256 {
            return Err("Cargo package manifest changed during verification".to_owned());
        }
        let archive_dir = target_dir.join("package");
        let entries = fs::read_dir(&archive_dir)
            .map_err(|_| "Cargo did not produce exactly one package archive".to_owned())?;
        let archives: Vec<_> = entries
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".crate"))
            .collect();
        if archives.len() != 1 {
            return Err("Cargo did not produce exactly one package archive".to_owned());
        }
        let metadata = fs::symlink_metadata(archives[0].path())
            .map_err(|_| "Cargo package archive is not a regular file".to_owned())?;
        if !metadata.file_type().is_file() {
            return Err("Cargo package archive is not a regular file".to_owned());
        }
        result.push(RustPackageArtifactResult {
            name: package.name,
            version: package.version,
            manifest_path: package.relative_manifest,
            manifest_sha256,
            artifact_name: archives[0].file_name().to_string_lossy().into_owned(),
            artifact_sha256: sha256_file(&archives[0].path())?,
        });
        drop(temp);
    }
    let package_count = result.len();
    Ok(RustPackageVerificationResult {
        workspace_path: prepared.workspace_path,
        packages: result,
        passed: true,
        provenance: "not-assessed",
        summary: format!(
            "Cargo packaged and verified {package_count} selected workspace crate(s); artifacts were removed after digest calculation"
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CommandOutputError};

    #[test]
    fn rejects_empty_package_selection() {
        let options = RustPackageOptions {
            repository_path: PathBuf::from("."),
            workspace_path: None,
            packages: Vec::new(),
            timeout_ms: None,
        };
        assert!(
            list_rust_package_files(&options)
                .unwrap_err()
                .contains("1 to 64")
        );
    }

    #[test]
    fn rejects_parent_traversal_in_cargo_file_listing() {
        assert!(
            safe_files("../outside\n")
                .unwrap_err()
                .contains("invalid package file listing")
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_workspace_symlink_resolving_outside_repository() {
        use std::os::unix::fs::symlink;

        let repository = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(
            outside.path().join("Cargo.toml"),
            "[workspace]\nmembers = []\n",
        )
        .unwrap();
        symlink(outside.path(), repository.path().join("external")).unwrap();
        let runner =
            |_options: &CapturedCommandOptions| -> Result<CapturedCommand, CommandOutputError> {
                unreachable!()
            };
        let options = RustPackageOptions {
            repository_path: repository.path().to_path_buf(),
            workspace_path: Some(PathBuf::from("external")),
            packages: vec!["crate".into()],
            timeout_ms: None,
        };
        assert!(
            list_rust_package_files_with(&options, &runner)
                .unwrap_err()
                .contains("repository, workspacePath, or package selection is invalid")
        );
    }

    #[test]
    fn runner_boundary_is_injectable() {
        let runner =
            |_options: &CapturedCommandOptions| -> Result<CapturedCommand, CommandOutputError> {
                unreachable!()
            };
        let options = RustPackageOptions {
            repository_path: PathBuf::from("."),
            workspace_path: None,
            packages: vec!["--workspace".into()],
            timeout_ms: None,
        };
        assert!(
            list_rust_package_files_with(&options, &runner)
                .unwrap_err()
                .contains("invalid")
        );
    }
}
