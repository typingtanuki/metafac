//! Bounded Syft SBOM generation for repository inputs and digest-pinned images.

use crate::command_output::{CommandOutput, CommandOutputOptions, CommandRunner};
use crate::source_snapshot::working_tree_fingerprint;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

pub const MAX_SBOM_TIMEOUT_MS: u64 = 300_000;
const MAX_SBOM_BYTES: u64 = 64 * 1024 * 1024;
static GENERATOR_VERSION_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$")
        .expect("static generator version pattern is valid")
});

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SbomFormat {
    CycloneDxJson,
    SpdxJson,
}
impl SbomFormat {
    fn arg(&self) -> &'static str {
        match self {
            Self::CycloneDxJson => "cyclonedx-json",
            Self::SpdxJson => "spdx-json",
        }
    }
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SbomTarget {
    SourceDirectory { path: String },
    Package { path: String },
    Binary { path: String },
    Image { reference: String, source: String },
}
#[derive(Clone, Debug)]
pub struct GenerateSbomOptions {
    pub repository_path: PathBuf,
    pub target: SbomTarget,
    pub format: SbomFormat,
    pub output_path: String,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SbomCommandRecord {
    pub operation: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub output_file: PathBuf,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SbomResult {
    pub passed: bool,
    pub outcome: String,
    pub target: SbomTarget,
    pub scope: String,
    pub format: SbomFormat,
    pub generator_name: Option<String>,
    pub generator_version: Option<String>,
    pub source_fingerprint: String,
    pub input_sha256: Option<String>,
    pub image_digest: Option<String>,
    pub sbom_path: String,
    pub sbom_sha256: Option<String>,
    pub sbom_size_bytes: Option<u64>,
    pub component_count: Option<usize>,
    pub commands: Vec<SbomCommandRecord>,
    pub summary: String,
}

fn timeout(value: Option<u64>) -> Result<u64, String> {
    let ms = value.unwrap_or(MAX_SBOM_TIMEOUT_MS);
    if !(1_000..=MAX_SBOM_TIMEOUT_MS).contains(&ms) {
        Err(format!(
            "SBOM generation timeout must be between 1000 and {MAX_SBOM_TIMEOUT_MS} milliseconds"
        ))
    } else {
        Ok(ms)
    }
}
fn within(root: &Path, path: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}
fn relative_path(path: &str, label: &str) -> Result<(), String> {
    if path.trim().is_empty()
        || path.contains('\0')
        || Path::new(path).is_absolute()
        || path.contains('\\')
        || Path::new(path).components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{label} must be a repository-relative path that stays inside the repository"
        ));
    }
    if path.split('/').any(|part| {
        [".git", ".beads"]
            .iter()
            .any(|meta| part.eq_ignore_ascii_case(meta))
    }) {
        return Err(format!("{label} cannot be inside Git or Beads metadata"));
    }
    Ok(())
}
fn hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "SBOM input is unreadable".to_owned())?;
    let mut digest = Sha256::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "SBOM input is unreadable".to_owned())?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
fn stable_hash(path: &Path) -> Result<String, String> {
    let before = fs::metadata(path).map_err(|_| "SBOM input is unreadable".to_owned())?;
    if !before.is_file() {
        return Err("SBOM input must be a regular file".into());
    }
    let digest = hash(path)?;
    let second = hash(path)?;
    let after = fs::metadata(path).map_err(|_| "SBOM input is unreadable".to_owned())?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || digest != second
    {
        return Err("SBOM input changed while calculating its digest".into());
    }
    Ok(digest)
}
struct Resolved {
    source: String,
    input_path: Option<PathBuf>,
    input_sha256: Option<String>,
    image_digest: Option<String>,
}
fn resolve_target(root: &Path, target: &SbomTarget) -> Result<Resolved, String> {
    match target {
        SbomTarget::Image { reference, source } => {
            let digest_sep = reference.rfind('@');
            let valid_digest = digest_sep.is_some_and(|i| {
                reference[i..].len() == 72
                    && reference[i..].starts_with("@sha256:")
                    && reference[i + 8..].bytes().all(|c| c.is_ascii_hexdigit())
            });
            if !valid_digest
                || reference.contains(char::is_whitespace)
                || reference.contains('\0')
                || reference.contains("://")
                || reference[..digest_sep.unwrap_or(0)].contains('@')
            {
                return Err("Image references must be credential-free and pinned to an immutable sha256 digest".into());
            }
            if !["registry", "docker", "podman", "containerd"].contains(&source.as_str()) {
                return Err("Image source must be explicitly selected".into());
            }
            Ok(Resolved {
                source: format!("{source}:{reference}"),
                input_path: None,
                input_sha256: None,
                image_digest: Some(reference[digest_sep.unwrap() + 1..].to_ascii_lowercase()),
            })
        }
        kind => {
            let path = match kind {
                SbomTarget::SourceDirectory { path }
                | SbomTarget::Package { path }
                | SbomTarget::Binary { path } => path,
                _ => unreachable!(),
            };
            relative_path(path, "SBOM target path")?;
            let candidate = root.join(path);
            let info = fs::symlink_metadata(&candidate)
                .map_err(|_| format!("SBOM target is missing or unreadable: {path}"))?;
            let directory = matches!(kind, SbomTarget::SourceDirectory { .. });
            if directory && !info.is_dir() {
                return Err("Source SBOM target must be a directory".into());
            }
            if !directory && !info.file_type().is_file() {
                return Err("Package or binary SBOM target must be a regular file".into());
            }
            let resolved = fs::canonicalize(candidate).map_err(|_| "SBOM target is unavailable")?;
            if !within(root, &resolved) {
                return Err("SBOM target must resolve inside the repository".into());
            }
            let input_sha256 = if directory {
                None
            } else {
                Some(stable_hash(&resolved)?)
            };
            Ok(Resolved {
                source: format!(
                    "{}:{}",
                    if directory { "dir" } else { "file" },
                    resolved.display()
                ),
                input_path: Some(resolved),
                input_sha256,
                image_digest: None,
            })
        }
    }
}
fn output_path(root: &Path, selected: &str) -> Result<(PathBuf, String), String> {
    relative_path(selected, "SBOM output path")?;
    if !selected.to_ascii_lowercase().ends_with(".json") {
        return Err("SBOM output path must use the .json extension".into());
    }
    let candidate = root.join(selected);
    let parent = fs::canonicalize(
        candidate
            .parent()
            .ok_or("SBOM output directory must already exist inside the repository")?,
    )
    .map_err(|_| "SBOM output directory must already exist inside the repository")?;
    if !within(root, &parent) {
        return Err("SBOM output directory must resolve inside the repository".into());
    }
    let result = parent.join(candidate.file_name().ok_or("Invalid SBOM output path")?);
    if fs::symlink_metadata(&result).is_ok() {
        return Err("SBOM output path already exists; existing output is never overwritten".into());
    }
    let rel = result
        .strip_prefix(root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    Ok((result, rel))
}
fn version(command: &CommandOutput) -> Option<String> {
    if command.exit_code != 0 || command.timed_out || command.launch_error_code.is_some() {
        return None;
    }
    let text = command.tail.join("\n");
    let value: Value = serde_json::from_str(&text).ok()?;
    let v = value.get("version")?.as_str()?;
    (&*GENERATOR_VERSION_PATTERN)
        .is_match(v)
        .then(|| v.to_owned())
}
fn component_count(value: &Value, format: &SbomFormat) -> Option<usize> {
    match format {
        SbomFormat::CycloneDxJson => {
            if value.get("bomFormat")?.as_str()? != "CycloneDX"
                || !value.get("specVersion")?.is_string()
            {
                return None;
            }
            match value.get("components") {
                None => Some(0),
                Some(v) => Some(v.as_array()?.len()),
            }
        }
        SbomFormat::SpdxJson => {
            if !value.get("spdxVersion")?.as_str()?.starts_with("SPDX-")
                || !value.get("SPDXID")?.is_string()
            {
                return None;
            }
            Some(value.get("packages")?.as_array()?.len())
        }
    }
}
fn record(operation: &str, command: &CommandOutput) -> SbomCommandRecord {
    SbomCommandRecord {
        operation: operation.into(),
        exit_code: command.exit_code,
        timed_out: command.timed_out,
        output_file: command.output_file.clone(),
    }
}
fn outcome(command: &CommandOutput) -> &'static str {
    if command.timed_out {
        "timed-out"
    } else if command.exit_code != 0 || command.launch_error_code.is_some() {
        "tool-error"
    } else {
        "succeeded"
    }
}

pub fn generate_sbom(
    options: &GenerateSbomOptions,
    runner: &dyn CommandRunner,
) -> Result<SbomResult, String> {
    let ms = timeout(options.timeout_ms)?;
    let root =
        fs::canonicalize(&options.repository_path).map_err(|_| "Repository path is unavailable")?;
    let target = options.target.clone();
    let resolved = resolve_target(&root, &target)?;
    let (output, output_relative) = output_path(&root, &options.output_path)?;
    if resolved.input_path.as_ref().is_some_and(|p| p == &output) {
        return Err("SBOM output cannot replace its selected input".into());
    }
    let initial_fingerprint = working_tree_fingerprint(&root)?;
    let mut commands = Vec::new();
    let mut outcome_name = "succeeded";
    let mut generator_version = None;
    let mut count = None;
    let mut sbom_hash = None;
    let mut sbom_size = None;
    let version_result = runner.run(&CommandOutputOptions {
        file: "syft".into(),
        args: vec!["version".into(), "--output".into(), "json".into()],
        cwd: root.clone(),
        timeout_ms: Some(ms),
        tail_lines: Some(10),
        print_tail: false,
    });
    match version_result {
        Err(_) => outcome_name = "tool-error",
        Ok(cmd) => {
            commands.push(record("version", &cmd));
            generator_version = version(&cmd);
            if generator_version.is_none() {
                outcome_name = if outcome(&cmd) == "succeeded" {
                    "tool-error"
                } else {
                    outcome(&cmd)
                };
            }
        }
    }
    if outcome_name == "succeeded" {
        let mut args = vec![
            "scan".into(),
            resolved.source.clone(),
            "--output".into(),
            format!("{}={}", options.format.arg(), output.display()),
            "--quiet".into(),
        ];
        if matches!(target, SbomTarget::SourceDirectory { .. }) {
            args.extend([
                "--base-path".into(),
                resolved
                    .input_path
                    .as_ref()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
            ]);
        }
        match runner.run(&CommandOutputOptions {
            file: "syft".into(),
            args,
            cwd: root.clone(),
            timeout_ms: Some(ms),
            tail_lines: Some(30),
            print_tail: false,
        }) {
            Err(_) => outcome_name = "tool-error",
            Ok(cmd) => {
                commands.push(record("scan", &cmd));
                outcome_name = outcome(&cmd);
            }
        }
    }
    if outcome_name == "succeeded" {
        let inspected = (|| -> Result<(usize, String, u64), String> {
            let resolved_output = fs::canonicalize(&output).map_err(|_| "SBOM output missing")?;
            if !within(&root, &resolved_output) {
                return Err("SBOM output resolved outside the repository".into());
            }
            let before =
                fs::symlink_metadata(&resolved_output).map_err(|_| "SBOM output missing")?;
            if !before.file_type().is_file() || before.len() == 0 || before.len() > MAX_SBOM_BYTES {
                return Err(
                    "SBOM output is not a regular file within the 64 MiB size limit".into(),
                );
            }
            let file = fs::File::open(&resolved_output).map_err(|_| "SBOM output unreadable")?;
            let mut bytes = Vec::new();
            file.take(MAX_SBOM_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| "SBOM output unreadable")?;
            if bytes.len() as u64 > MAX_SBOM_BYTES {
                return Err(
                    "SBOM output is not a regular file within the 64 MiB size limit".into(),
                );
            }
            let after =
                fs::symlink_metadata(&resolved_output).map_err(|_| "SBOM output changed")?;
            if before.len() != after.len()
                || before.modified().ok() != after.modified().ok()
                || bytes.len() as u64 != before.len()
            {
                return Err("SBOM output changed while it was being inspected".into());
            }
            let document: Value =
                serde_json::from_slice(&bytes).map_err(|_| "Invalid SBOM JSON")?;
            let component_count =
                component_count(&document, &options.format).ok_or("Invalid SBOM schema")?;
            Ok((
                component_count,
                format!("{:x}", Sha256::digest(&bytes)),
                bytes.len() as u64,
            ))
        })();
        match inspected {
            Ok((n, d, s)) => {
                count = Some(n);
                sbom_hash = Some(d);
                sbom_size = Some(s);
            }
            Err(_) => outcome_name = "invalid-output",
        }
    }
    let source_stable = (|| -> Result<bool, String> {
        if initial_fingerprint != working_tree_fingerprint(&root)? {
            return Ok(false);
        }
        if let Some(path) = &resolved.input_path {
            if matches!(target, SbomTarget::SourceDirectory { .. }) {
                return Ok(fs::canonicalize(path).is_ok_and(|p| within(&root, &p)));
            }
            if stable_hash(path)? != resolved.input_sha256.as_deref().unwrap_or("") {
                return Ok(false);
            }
        }
        Ok(true)
    })()
    .unwrap_or(false);
    if !source_stable {
        outcome_name = "source-changed";
    }
    let passed = outcome_name == "succeeded";
    let scope = if matches!(target, SbomTarget::SourceDirectory { .. }) {
        "source"
    } else {
        "deployed-artifact"
    };
    let summary = if passed {
        format!(
            "Generated {} SBOM for selected target ({} components)",
            options.format.arg(),
            count.unwrap_or(0)
        )
    } else {
        format!("SBOM generation {outcome_name}")
    };
    Ok(SbomResult {
        passed,
        outcome: outcome_name.into(),
        target,
        scope: scope.into(),
        format: options.format.clone(),
        generator_name: generator_version.as_ref().map(|_| "Anchore Syft".into()),
        generator_version,
        source_fingerprint: initial_fingerprint,
        input_sha256: resolved.input_sha256,
        image_digest: resolved.image_digest,
        sbom_path: output_relative,
        sbom_sha256: sbom_hash,
        sbom_size_bytes: sbom_size,
        component_count: count,
        commands,
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::process::Command;

    fn repo() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(".gitignore"), "sbom/\n").unwrap();
        fs::write(root.path().join("package.zip"), b"package").unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("src/main.rs"), b"source").unwrap();
        for args in [
            vec!["init"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test"],
            vec!["add", "."],
            vec!["commit", "-m", "fixture"],
        ] {
            let mut command = Command::new("git");
            command.arg("-C").arg(root.path()).args(args);
            assert!(command.status().unwrap().success());
        }
        fs::create_dir(root.path().join("sbom")).unwrap();
        root
    }
    fn command(exit_code: i32, tail: Vec<String>, output_file: PathBuf) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file,
            line_count: tail.len(),
            tail,
            timed_out: false,
            launch_error_code: None,
        }
    }
    fn runner(document: Value) -> impl CommandRunner {
        move |options: &CommandOutputOptions| {
            if options.args.first().is_some_and(|a| a == "version") {
                Ok(command(
                    0,
                    vec![r#"{"version":"1.54.0"}"#.into()],
                    PathBuf::from("/tmp/version.log"),
                ))
            } else {
                let spec =
                    &options.args[options.args.iter().position(|a| a == "--output").unwrap() + 1];
                let path = spec.split_once('=').unwrap().1;
                fs::write(path, serde_json::to_vec(&document).unwrap()).unwrap();
                Ok(command(0, vec![], PathBuf::from("/tmp/scan.log")))
            }
        }
    }
    #[test]
    fn generates_digest_bound_package_and_spdx_source_reports() {
        let root = repo();
        let result = generate_sbom(
            &GenerateSbomOptions {
                repository_path: root.path().into(),
                target: SbomTarget::Package {
                    path: "package.zip".into(),
                },
                format: SbomFormat::CycloneDxJson,
                output_path: "sbom/package.json".into(),
                timeout_ms: None,
            },
            &runner(
                json!({"bomFormat":"CycloneDX","specVersion":"1.6","components":[{"name":"x"}]}),
            ),
        )
        .unwrap();
        assert!(result.passed);
        assert_eq!(result.component_count, Some(1));
        assert!(result.input_sha256.is_some());
        assert_eq!(result.commands.len(), 2);
        let source = generate_sbom(
            &GenerateSbomOptions {
                repository_path: root.path().into(),
                target: SbomTarget::SourceDirectory { path: "src".into() },
                format: SbomFormat::SpdxJson,
                output_path: "sbom/source.json".into(),
                timeout_ms: None,
            },
            &runner(json!({"spdxVersion":"SPDX-2.3","SPDXID":"SPDXRef-DOCUMENT","packages":[{}]})),
        )
        .unwrap();
        assert_eq!(source.scope, "source");
        assert_eq!(source.component_count, Some(1));
    }
    #[test]
    fn pins_images_and_classifies_invalid_output_without_leaking_logs() {
        let root = repo();
        let called = std::sync::atomic::AtomicBool::new(false);
        let bad = |_: &CommandOutputOptions| {
            called.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(command(0, vec![], PathBuf::from("/tmp/private.log")))
        };
        let mutable = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Image {
                reference: "registry/app:tag".into(),
                source: "registry".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "sbom/image.json".into(),
            timeout_ms: None,
        };
        assert!(
            generate_sbom(&mutable, &bad)
                .unwrap_err()
                .contains("pinned")
        );
        assert!(!called.load(std::sync::atomic::Ordering::SeqCst));
        let invalid = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Binary {
                path: "package.zip".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "sbom/bad.json".into(),
            timeout_ms: None,
        };
        let result = generate_sbom(&invalid, &runner(json!({"notAnSbom":true}))).unwrap();
        assert_eq!(result.outcome, "invalid-output");
        assert!(!result.passed);
    }
    #[test]
    fn image_digest_source_is_explicit_and_source_mutation_fails_closed() {
        let root = repo();
        let reference = format!("registry.example/app@sha256:{}", "a".repeat(64));
        let seen = std::sync::Mutex::new(String::new());
        let output = |options: &CommandOutputOptions| {
            if options.args.first().is_some_and(|v| v == "scan") {
                *seen.lock().unwrap() = options.args[1].clone();
            }
            let command =
                runner(json!({"bomFormat":"CycloneDX","specVersion":"1.6","components":[]}));
            command.run(options)
        };
        let opts = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Image {
                reference: reference.clone(),
                source: "registry".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "sbom/image.json".into(),
            timeout_ms: None,
        };
        let image_result = generate_sbom(&opts, &output).unwrap();
        assert_eq!(
            image_result.image_digest,
            Some(format!("sha256:{}", "a".repeat(64)))
        );
        assert_eq!(*seen.lock().unwrap(), format!("registry:{reference}"));
        let mutate = |options: &CommandOutputOptions| {
            let c = runner(json!({"bomFormat":"CycloneDX","specVersion":"1.6","components":[]}));
            let result = c.run(options)?;
            if options.args.first().is_some_and(|v| v == "scan") {
                fs::write(root.path().join("src/main.rs"), b"changed").unwrap();
            }
            Ok(result)
        };
        let source = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::SourceDirectory { path: "src".into() },
            format: SbomFormat::CycloneDxJson,
            output_path: "sbom/source.json".into(),
            timeout_ms: None,
        };
        assert_eq!(
            generate_sbom(&source, &mutate).unwrap().outcome,
            "source-changed"
        );
    }
    #[test]
    fn reports_tool_timeout_and_never_overwrites_existing_output() {
        let root = repo();
        let options = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Binary {
                path: "package.zip".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "sbom/timeout.json".into(),
            timeout_ms: None,
        };
        let timeout = |_: &CommandOutputOptions| {
            Ok(CommandOutput {
                exit_code: 1,
                output_file: "/tmp/syft.log".into(),
                line_count: 0,
                tail: vec![],
                timed_out: true,
                launch_error_code: None,
            })
        };
        assert_eq!(
            generate_sbom(&options, &timeout).unwrap().outcome,
            "timed-out"
        );
        fs::write(root.path().join("sbom/existing.json"), b"preserve").unwrap();
        let existing = GenerateSbomOptions {
            output_path: "sbom/existing.json".into(),
            ..options
        };
        let invoked = std::sync::atomic::AtomicBool::new(false);
        let no_run = |_: &CommandOutputOptions| {
            invoked.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(command(0, vec![], PathBuf::from("/tmp/unused")))
        };
        assert!(
            generate_sbom(&existing, &no_run)
                .unwrap_err()
                .contains("never overwritten")
        );
        assert!(!invoked.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(
            fs::read(root.path().join("sbom/existing.json")).unwrap(),
            b"preserve"
        );
    }
    #[cfg(unix)]
    #[test]
    fn rejects_output_parent_symlink_escape_before_running_syft() {
        let root = repo();
        let outside = tempfile::tempdir().unwrap();
        if std::os::unix::fs::symlink(outside.path(), root.path().join("external")).is_err() {
            return;
        }
        let invoked = std::sync::atomic::AtomicBool::new(false);
        let runner = |_: &CommandOutputOptions| {
            invoked.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(command(0, vec![], PathBuf::from("/tmp/unused")))
        };
        let options = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Binary {
                path: "package.zip".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "external/escape.json".into(),
            timeout_ms: None,
        };
        assert!(
            generate_sbom(&options, &runner)
                .unwrap_err()
                .contains("resolve inside the repository")
        );
        assert!(!invoked.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[cfg(not(unix))]
    #[test]
    fn rejects_output_parent_traversal_before_running_syft() {
        let root = repo();
        let invoked = std::sync::atomic::AtomicBool::new(false);
        let runner = |_: &CommandOutputOptions| {
            invoked.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(command(0, vec![], PathBuf::from("/tmp/unused")))
        };
        let options = GenerateSbomOptions {
            repository_path: root.path().into(),
            target: SbomTarget::Binary {
                path: "package.zip".into(),
            },
            format: SbomFormat::CycloneDxJson,
            output_path: "../escape.json".into(),
            timeout_ms: None,
        };
        assert!(
            generate_sbom(&options, &runner)
                .unwrap_err()
                .contains("repository-relative")
        );
        assert!(!invoked.load(std::sync::atomic::Ordering::SeqCst));
    }
}
