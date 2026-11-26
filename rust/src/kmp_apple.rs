//! Kotlin/Native Apple artifact inspection and framework builds.

use crate::command_output::{CommandOutputOptions, CommandRunner};
use crate::source_snapshot::working_tree_fingerprint;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const GRADLE_TIMEOUT_MS: u64 = 600_000;
const TOOL_TIMEOUT_MS: u64 = 30_000;
const MAX_PLIST_JSON_BYTES: u64 = 1_048_576;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KmpAppleArtifactKind {
    Framework,
    Xcframework,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpAppleFrameworkTarget {
    pub target: String,
    pub task: String,
    pub artifact_path: PathBuf,
    pub kind: KmpAppleArtifactKind,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpAppleFrameworkSlice {
    pub identifier: String,
    pub platform: String,
    pub variant: Option<String>,
    pub architectures: Vec<String>,
    pub library_path: String,
    pub sha256: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpAppleBuiltTarget {
    pub target: String,
    pub task: String,
    pub kind: KmpAppleArtifactKind,
    pub artifact_path: PathBuf,
    pub artifact_sha256: String,
    pub slices: Vec<KmpAppleFrameworkSlice>,
    pub args: Vec<String>,
    pub output_file: Option<PathBuf>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpAppleFrameworkBuildResult {
    pub targets: Vec<KmpAppleBuiltTarget>,
    pub source_fingerprint: String,
    pub source_stable: bool,
}

fn safe_component(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpSwiftPmPackageOptions {
    pub repository_path: PathBuf,
    pub xcframework_path: PathBuf,
    pub output_directory: PathBuf,
    pub archive_name: String,
    pub package_name: String,
    pub target_name: String,
    pub archive_url: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmpSwiftPmPackageResult {
    pub xcframework_path: PathBuf,
    pub xcframework_sha256: String,
    pub archive_path: PathBuf,
    pub archive_sha256: String,
    pub swift_pm_checksum: String,
    pub manifest_path: PathBuf,
    pub manifest_sha256: String,
    pub slices: Vec<KmpAppleFrameworkSlice>,
    pub output_files: Vec<PathBuf>,
}
/// Validates XCFramework Info.plist's AvailableLibraries records.
pub fn parse_kmp_xcframework_libraries(
    info: &Value,
) -> Result<Vec<KmpAppleFrameworkSlice>, String> {
    let libraries = info
        .get("AvailableLibraries")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .ok_or("XCFramework Info.plist has no AvailableLibraries slices")?;
    let mut identifiers = HashSet::new();
    let mut slices = Vec::with_capacity(libraries.len());
    for library in libraries {
        let record = library
            .as_object()
            .ok_or("XCFramework slice record must be an object")?;
        let identifier = record
            .get("LibraryIdentifier")
            .and_then(Value::as_str)
            .ok_or("XCFramework slice has an invalid or duplicate LibraryIdentifier")?;
        if !safe_component(identifier) || !identifiers.insert(identifier) {
            return Err("XCFramework slice has an invalid or duplicate LibraryIdentifier".into());
        }
        let platform = record
            .get("SupportedPlatform")
            .and_then(Value::as_str)
            .filter(|value| safe_component(value))
            .ok_or_else(|| {
                format!("XCFramework slice {identifier} has an invalid SupportedPlatform")
            })?;
        let library_path = record
            .get("LibraryPath")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("XCFramework slice {identifier} has an unsafe LibraryPath"))?;
        let path = Path::new(library_path);
        if library_path.trim().is_empty()
            || path.is_absolute()
            || path.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(format!(
                "XCFramework slice {identifier} has an unsafe LibraryPath"
            ));
        }
        let architectures = record
            .get("SupportedArchitectures")
            .and_then(Value::as_array)
            .filter(|values| !values.is_empty())
            .ok_or_else(|| {
                format!("XCFramework slice {identifier} has invalid SupportedArchitectures")
            })?;
        let mut archs = Vec::with_capacity(architectures.len());
        for architecture in architectures {
            let architecture = architecture
                .as_str()
                .filter(|value| {
                    !value.is_empty()
                        && value
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                })
                .ok_or_else(|| {
                    format!("XCFramework slice {identifier} has invalid SupportedArchitectures")
                })?;
            if archs.iter().any(|known| known == architecture) {
                return Err(format!(
                    "XCFramework slice {identifier} has duplicate architectures"
                ));
            }
            archs.push(architecture.to_owned());
        }
        let variant = match record.get("SupportedPlatformVariant") {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) if safe_component(value) => Some(value.clone()),
            _ => {
                return Err(format!(
                    "XCFramework slice {identifier} has an invalid platform variant"
                ));
            }
        };
        slices.push(KmpAppleFrameworkSlice {
            identifier: identifier.to_owned(),
            platform: platform.to_owned(),
            variant,
            architectures: archs,
            library_path: library_path.to_owned(),
            sha256: None,
        });
    }
    Ok(slices)
}

fn validate_targets(targets: &[KmpAppleFrameworkTarget]) -> Result<(), String> {
    if targets.is_empty() {
        return Err("At least one KMP Apple framework target is required".into());
    }
    let mut tasks = HashSet::new();
    let mut artifacts = HashSet::new();
    for target in targets {
        if target.target.trim().is_empty() || target.target.contains('\0') {
            return Err("Every KMP Apple artifact needs a target label".into());
        }
        if target.task.is_empty()
            || !target
                .task
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
        {
            return Err(format!("Invalid Gradle task name: {}", target.task));
        }
        if !tasks.insert(&target.task) {
            return Err(format!("Duplicate KMP Apple Gradle task: {}", target.task));
        }
        if !artifacts.insert(&target.artifact_path) {
            return Err(format!(
                "Duplicate KMP Apple artifact path: {}",
                target.artifact_path.display()
            ));
        }
        if target.artifact_path.is_absolute()
            || target
                .artifact_path
                .components()
                .any(|component| matches!(component, Component::ParentDir))
        {
            return Err("Artifact path must stay inside the repository".into());
        }
    }
    Ok(())
}

fn run(
    runner: &dyn CommandRunner,
    file: &Path,
    args: &[String],
    cwd: &Path,
    timeout: u64,
) -> Result<crate::command_output::CommandOutput, String> {
    let result = runner
        .run(&CommandOutputOptions {
            file: file.to_owned(),
            args: args.to_vec(),
            cwd: cwd.to_owned(),
            tail_lines: Some(30),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err(format!(
            "{} {} timed out; full output: {}",
            file.display(),
            args.join(" "),
            result.output_file.display()
        ));
    }
    if let Some(code) = &result.launch_error_code {
        return Err(format!("{} could not be launched ({code})", file.display()));
    }
    Ok(result)
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn hash_artifact(path: &Path) -> Result<String, String> {
    let root = path.canonicalize().map_err(|error| error.to_string())?;
    fn visit(
        path: &Path,
        relative: &Path,
        root: &Path,
        visited: &mut HashSet<PathBuf>,
        hash: &mut Sha256,
    ) -> Result<(), String> {
        let info = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
        if info.file_type().is_symlink() {
            let target = path.canonicalize().map_err(|error| error.to_string())?;
            if !target.starts_with(root) {
                return Err(format!(
                    "Artifact symlink escapes its root: {}",
                    relative.display()
                ));
            }
            let link = fs::read_link(path).map_err(|error| error.to_string())?;
            hash.update(format!(
                "L\0{}\0{}\0",
                relative.display(),
                link.to_string_lossy()
            ));
            return visit(&target, relative, root, visited, hash);
        }
        if info.is_dir() {
            hash.update(format!("D\0{}\0", relative.display()));
            let canonical = path.canonicalize().map_err(|error| error.to_string())?;
            if !visited.insert(canonical) {
                return Ok(());
            }
            let mut entries = fs::read_dir(path)
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;
            entries.sort_by_key(|entry| entry.file_name());
            for entry in entries {
                visit(
                    &entry.path(),
                    &relative.join(entry.file_name()),
                    root,
                    visited,
                    hash,
                )?;
            }
            return Ok(());
        }
        if !info.is_file() {
            return Err(format!(
                "Unsupported file type in KMP Apple artifact: {}",
                relative.display()
            ));
        }
        hash.update(format!("F\0{}\0{}\0", relative.display(), info.len()));
        let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            hash.update(&buffer[..count]);
        }
        Ok(())
    }
    let mut hash = Sha256::new();
    visit(&root, Path::new("."), &root, &mut HashSet::new(), &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

/// Packages an existing XCFramework as a checksum-bound SwiftPM binary target.
pub fn package_kmp_apple_framework_for_swiftpm(
    options: &KmpSwiftPmPackageOptions,
    runner: &dyn CommandRunner,
) -> Result<KmpSwiftPmPackageResult, String> {
    if !cfg!(target_os = "macos") {
        return Err(
            "Kotlin/Native Apple framework operations require macOS with Xcode Command Line Tools"
                .into(),
        );
    }
    if options.archive_name.is_empty()
        || options.archive_name.contains("..")
        || !options.archive_name.ends_with(".zip")
        || !options
            .archive_name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("SwiftPM archiveName must be a simple .zip filename".into());
    }
    for (label, value) in [
        ("packageName", &options.package_name),
        ("targetName", &options.target_name),
    ] {
        if value.trim().is_empty() || value.contains('\0') {
            return Err(format!("SwiftPM {label} is required"));
        }
    }
    let archive_url = url::Url::parse(&options.archive_url)
        .map_err(|_| "SwiftPM archiveUrl must be an absolute HTTPS URL")?;
    if archive_url.scheme() != "https"
        || !archive_url.username().is_empty()
        || archive_url.password().is_some()
    {
        return Err("SwiftPM archiveUrl must use HTTPS and contain no credentials".into());
    }
    let root = options
        .repository_path
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let xcframework_input = if options.xcframework_path.is_absolute() {
        options.xcframework_path.clone()
    } else {
        root.join(&options.xcframework_path)
    };
    let xcframework = xcframework_input
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let output_input = if options.output_directory.is_absolute() {
        options.output_directory.clone()
    } else {
        root.join(&options.output_directory)
    };
    let output = output_input
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !xcframework.starts_with(&root) || !output.starts_with(&root) {
        return Err("SwiftPM paths must stay inside the repository".into());
    }
    if !xcframework.is_dir() || !output.is_dir() {
        return Err("XCFramework and SwiftPM output directory must be directories".into());
    }
    if output == xcframework || output.starts_with(&xcframework) {
        return Err("SwiftPM output directory must not be inside the XCFramework".into());
    }
    let archive = output.join(&options.archive_name);
    let manifest = output.join("Package.swift");
    if archive.exists() || manifest.exists() {
        return Err(
            "SwiftPM archive or Package.swift already exists; refusing to overwrite".into(),
        );
    }
    for (file, args) in [
        ("xcodebuild", vec!["-version".into()]),
        ("swift", vec!["--version".into()]),
    ] {
        if run(runner, Path::new(file), &args, &root, TOOL_TIMEOUT_MS)?.exit_code != 0 {
            return Err(format!(
                "Required Apple tool check failed: {file} {}",
                args.join(" ")
            ));
        }
    }
    let xcframework_sha256 = hash_artifact(&xcframework)?;
    let temporary = tempfile::Builder::new()
        .prefix("metafac-kmp-xcframework-")
        .tempdir()
        .map_err(|error| error.to_string())?;
    let json_path = temporary.path().join("Info.json");
    let plist_result = run(
        runner,
        Path::new("plutil"),
        &[
            "-convert".into(),
            "json".into(),
            "-o".into(),
            json_path.to_string_lossy().into_owned(),
            xcframework
                .join("Info.plist")
                .to_string_lossy()
                .into_owned(),
        ],
        &root,
        TOOL_TIMEOUT_MS,
    )?;
    if plist_result.exit_code != 0 {
        return Err("Could not convert XCFramework Info.plist to JSON".into());
    }
    let metadata = fs::metadata(&json_path).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_PLIST_JSON_BYTES {
        return Err("XCFramework Info.plist JSON exceeds the supported size".into());
    }
    let info: Value =
        serde_json::from_slice(&fs::read(&json_path).map_err(|error| error.to_string())?)
            .map_err(|_| "XCFramework Info.plist JSON is malformed")?;
    let mut slices = parse_kmp_xcframework_libraries(&info)?;
    for slice in &mut slices {
        let library = xcframework
            .join(&slice.identifier)
            .join(&slice.library_path)
            .canonicalize()
            .map_err(|error| error.to_string())?;
        if !library.starts_with(&xcframework) {
            return Err(format!(
                "XCFramework slice {} resolves outside the bundle",
                slice.identifier
            ));
        }
        slice.sha256 = Some(hash_artifact(&library)?);
    }
    if archive.exists() {
        return Err("SwiftPM archive already exists; refusing to overwrite".into());
    }
    let zip = run(
        runner,
        Path::new("ditto"),
        &[
            "-c".into(),
            "-k".into(),
            "--sequesterRsrc".into(),
            "--keepParent".into(),
            xcframework.to_string_lossy().into_owned(),
            archive.to_string_lossy().into_owned(),
        ],
        &root,
        300_000,
    )?;
    if zip.exit_code != 0 {
        return Err("Could not create SwiftPM XCFramework archive".into());
    }
    if hash_artifact(&xcframework)? != xcframework_sha256 {
        return Err("XCFramework changed while SwiftPM packaging was running".into());
    }
    let archive_sha256 = hash_artifact(&archive)?;
    let checksum = run(
        runner,
        Path::new("swift"),
        &[
            "package".into(),
            "compute-checksum".into(),
            archive.to_string_lossy().into_owned(),
        ],
        &root,
        300_000,
    )?;
    if checksum.exit_code != 0 {
        return Err("SwiftPM checksum calculation failed".into());
    }
    let swift_pm_checksum = checksum
        .tail
        .join(" ")
        .split_whitespace()
        .last()
        .unwrap_or("")
        .to_owned();
    if swift_pm_checksum.len() != 64
        || !swift_pm_checksum
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err("SwiftPM returned a malformed archive checksum".into());
    }
    let package =
        serde_json::to_string(&options.package_name).map_err(|error| error.to_string())?;
    let target = serde_json::to_string(&options.target_name).map_err(|error| error.to_string())?;
    let url = serde_json::to_string(archive_url.as_str()).map_err(|error| error.to_string())?;
    let text = format!(
        "// swift-tools-version:5.3\nimport PackageDescription\n\nlet package = Package(\n    name: {package},\n    products: [\n        .library(name: {target}, targets: [{target}]),\n    ],\n    targets: [\n        .binaryTarget(name: {target}, url: {url}, checksum: {swift_pm_checksum:?}),\n    ]\n)\n"
    );
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&manifest)
        .map_err(|error| error.to_string())?;
    use std::io::Write;
    file.write_all(text.as_bytes())
        .map_err(|error| error.to_string())?;
    let validation = run(
        runner,
        Path::new("swift"),
        &[
            "package".into(),
            "--package-path".into(),
            output.to_string_lossy().into_owned(),
            "dump-package".into(),
        ],
        &root,
        300_000,
    )?;
    if validation.exit_code != 0 {
        return Err("Generated SwiftPM manifest is invalid".into());
    }
    let archive_relative = archive
        .strip_prefix(&root)
        .map_err(|_| "SwiftPM archive escaped repository")?
        .to_owned();
    let manifest_relative = manifest
        .strip_prefix(&root)
        .map_err(|_| "SwiftPM manifest escaped repository")?
        .to_owned();
    Ok(KmpSwiftPmPackageResult {
        xcframework_path: options.xcframework_path.clone(),
        xcframework_sha256,
        archive_path: archive_relative.clone(),
        archive_sha256,
        swift_pm_checksum,
        manifest_path: manifest_relative.clone(),
        manifest_sha256: hash_file(&manifest)?,
        slices,
        output_files: vec![archive_relative, manifest_relative],
    })
}

/// Builds explicitly selected targets and inspects generated framework artifacts on macOS only.
pub fn build_kmp_apple_frameworks(
    root: &Path,
    targets: &[KmpAppleFrameworkTarget],
    runner: &dyn CommandRunner,
) -> Result<KmpAppleFrameworkBuildResult, String> {
    if !cfg!(target_os = "macos") {
        return Err(
            "Kotlin/Native Apple framework operations require macOS with Xcode Command Line Tools"
                .into(),
        );
    }
    validate_targets(targets)?;

    let root = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve repository path: {error}"))?;
    for (file, args) in [
        ("xcodebuild", vec!["-version".to_owned()]),
        ("swift", vec!["--version".to_owned()]),
    ] {
        let result = run(runner, Path::new(file), &args, &root, TOOL_TIMEOUT_MS)?;
        if result.exit_code != 0 {
            return Err(format!(
                "Required Apple tool check failed: {file} {}",
                args.join(" ")
            ));
        }
    }
    if targets
        .iter()
        .any(|target| target.kind == KmpAppleArtifactKind::Framework)
    {
        let result = run(
            runner,
            Path::new("xcrun"),
            &["--find".into(), "lipo".into()],
            &root,
            TOOL_TIMEOUT_MS,
        )?;
        if result.exit_code != 0 {
            return Err("Required Apple tool check failed: xcrun --find lipo".into());
        }
    }
    let fingerprint = working_tree_fingerprint(&root)?;
    let mut built = Vec::with_capacity(targets.len());
    for target in targets {
        let artifact_input = root.join(&target.artifact_path);
        if !artifact_input.starts_with(&root) {
            return Err("Artifact path must stay inside the repository".into());
        }
        let wrapper = if root.join("gradlew").is_file() {
            PathBuf::from("./gradlew")
        } else {
            PathBuf::from("gradle")
        };
        let args = vec![target.task.clone(), "--console=plain".into()];
        let result = run(runner, &wrapper, &args, &root, GRADLE_TIMEOUT_MS)?;
        if result.exit_code != 0 {
            return Err(format!(
                "Gradle task {} failed; full output: {}",
                target.task,
                result.output_file.display()
            ));
        }
        let artifact = artifact_input
            .canonicalize()
            .map_err(|error| format!("Could not resolve artifact path: {error}"))?;
        if !artifact.starts_with(&root) {
            return Err("Artifact path resolves outside the repository".into());
        }
        let slices = match target.kind {
            KmpAppleArtifactKind::Xcframework => {
                let plist = artifact.join("Info.plist");
                let json = run(
                    runner,
                    Path::new("plutil"),
                    &[
                        "-convert".into(),
                        "json".into(),
                        "-o".into(),
                        "-".into(),
                        plist.to_string_lossy().into_owned(),
                    ],
                    &root,
                    TOOL_TIMEOUT_MS,
                )?;
                if json.exit_code != 0 {
                    return Err("Could not convert XCFramework Info.plist to JSON".into());
                }
                let data = json.tail.join("\n");
                if data.len() as u64 > MAX_PLIST_JSON_BYTES {
                    return Err("XCFramework Info.plist JSON exceeds the supported size".into());
                }
                let mut slices = parse_kmp_xcframework_libraries(
                    &serde_json::from_str(&data)
                        .map_err(|_| "XCFramework Info.plist JSON is malformed")?,
                )?;
                for slice in &mut slices {
                    let library = artifact
                        .join(&slice.identifier)
                        .join(&slice.library_path)
                        .canonicalize()
                        .map_err(|error| error.to_string())?;
                    if !library.starts_with(&artifact) {
                        return Err(format!(
                            "XCFramework slice {} resolves outside the bundle",
                            slice.identifier
                        ));
                    }
                    slice.sha256 = Some(hash_artifact(&library)?);
                }
                slices
            }
            KmpAppleArtifactKind::Framework => {
                let executable = artifact.join(
                    artifact
                        .file_stem()
                        .ok_or("Framework artifact has no name")?,
                );
                let executable = executable
                    .canonicalize()
                    .map_err(|error| error.to_string())?;
                if !executable.starts_with(&artifact) {
                    return Err("Framework executable resolves outside the bundle".into());
                }
                let output = run(
                    runner,
                    Path::new("xcrun"),
                    &[
                        "lipo".into(),
                        "-archs".into(),
                        executable.to_string_lossy().into_owned(),
                    ],
                    &root,
                    TOOL_TIMEOUT_MS,
                )?;
                if output.exit_code != 0 {
                    return Err("Could not inspect framework architectures".into());
                }
                let architectures = output
                    .tail
                    .join(" ")
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                if architectures.is_empty()
                    || architectures.iter().any(|architecture| {
                        !architecture
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                    })
                {
                    return Err(format!(
                        "Framework architecture output is malformed for {}",
                        target.target
                    ));
                }
                vec![KmpAppleFrameworkSlice {
                    identifier: target.target.clone(),
                    platform: target.target.clone(),
                    variant: None,
                    architectures,
                    library_path: executable
                        .strip_prefix(&artifact)
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                    sha256: Some(hash_artifact(&executable)?),
                }]
            }
        };
        built.push(KmpAppleBuiltTarget {
            target: target.target.clone(),
            task: target.task.clone(),
            kind: target.kind,
            artifact_path: target.artifact_path.clone(),
            artifact_sha256: hash_artifact(&artifact)?,
            slices,
            args,
            output_file: Some(result.output_file),
        });
    }
    if working_tree_fingerprint(&root)? != fingerprint {
        return Err("KMP Apple framework build changed the source tree".into());
    }
    Ok(KmpAppleFrameworkBuildResult {
        targets: built,
        source_fingerprint: fingerprint,
        source_stable: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_xcframework_slices_and_rejects_unsafe_records() {
        let info = serde_json::json!({"AvailableLibraries":[{"LibraryIdentifier":"ios-arm64","LibraryPath":"Shared.framework","SupportedArchitectures":["arm64"],"SupportedPlatform":"ios"},{"LibraryIdentifier":"ios-arm64-simulator","LibraryPath":"Shared.framework","SupportedArchitectures":["arm64","x86_64"],"SupportedPlatform":"ios","SupportedPlatformVariant":"simulator"}]});
        let slices = parse_kmp_xcframework_libraries(&info).unwrap();
        assert_eq!(slices[1].variant.as_deref(), Some("simulator"));
        assert!(
            parse_kmp_xcframework_libraries(&serde_json::json!({"AvailableLibraries":[]})).is_err()
        );
        let unsafe_path = serde_json::json!({"AvailableLibraries":[{"LibraryIdentifier":"ios-arm64","LibraryPath":"../outside","SupportedArchitectures":["arm64"],"SupportedPlatform":"ios"}]});
        assert!(
            parse_kmp_xcframework_libraries(&unsafe_path)
                .unwrap_err()
                .contains("unsafe LibraryPath")
        );
    }

    #[test]
    fn rejects_empty_selection_and_unsupported_host_before_tools() {
        assert!(validate_targets(&[]).is_err());
        if !cfg!(target_os = "macos") {
            let runner = |_options: &CommandOutputOptions| -> Result<
                crate::command_output::CommandOutput,
                crate::command_output::CommandOutputError,
            > { panic!("must not run") };
            let error = build_kmp_apple_frameworks(Path::new("."), &[], &runner).unwrap_err();
            assert!(error.contains("require macOS"));
        }
    }
}
