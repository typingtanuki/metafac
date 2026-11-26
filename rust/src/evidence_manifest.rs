//! Source-bound execution records with SHA-256 evidence for explicitly selected files.

use crate::source_snapshot::working_tree_fingerprint;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceArtifact {
    pub path: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct EvidenceTool {
    pub name: String,
    pub version: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct EvidenceCommand {
    pub file: String,
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceResult {
    pub exit_code: i64,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceManifest {
    pub version: u8,
    pub source_fingerprint: String,
    pub run_id: String,
    pub task: String,
    pub tool: EvidenceTool,
    pub command: EvidenceCommand,
    pub result: EvidenceResult,
    pub artifacts: Vec<EvidenceArtifact>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EvidenceManifestInput {
    pub source_fingerprint: String,
    pub run_id: String,
    pub task: String,
    pub tool: EvidenceTool,
    pub command: EvidenceCommand,
    pub result: EvidenceResult,
    pub artifact_paths: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EvidenceManifestCheck {
    Fresh,
    Stale(String),
}

fn nonempty(value: &str) -> bool {
    !value.trim().is_empty()
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn validate_manifest(manifest: &EvidenceManifest) -> Result<(), String> {
    if manifest.version != 1
        || !nonempty(&manifest.source_fingerprint)
        || !nonempty(&manifest.run_id)
        || !nonempty(&manifest.task)
        || !nonempty(&manifest.tool.name)
        || !nonempty(&manifest.tool.version)
        || !nonempty(&manifest.command.file)
        || manifest
            .artifacts
            .iter()
            .any(|artifact| !nonempty(&artifact.path) || !valid_sha256(&artifact.sha256))
    {
        return Err("Evidence manifest is invalid".into());
    }
    Ok(())
}

fn absolute_lexical(base: &Path, selected: &Path) -> Result<PathBuf, String> {
    let unresolved = if selected.is_absolute() {
        selected.to_path_buf()
    } else {
        base.join(selected)
    };
    let mut normalized = PathBuf::new();
    for component in unresolved.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                let _ = normalized.pop();
            }
            Component::Normal(part) => normalized.push(part),
        }
    }
    if !normalized.is_absolute() {
        return Err("Evidence artifact path could not be resolved".into());
    }
    Ok(normalized)
}

fn resolved_repository(repository_path: &Path) -> Result<PathBuf, String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required to fingerprint source".into());
    }
    let current_directory =
        std::env::current_dir().map_err(|_| "Could not resolve repository path".to_owned())?;
    absolute_lexical(&current_directory, repository_path)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file =
        File::open(path).map_err(|_| "Evidence artifact could not be read".to_owned())?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Evidence artifact could not be read".to_owned())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

/// Records caller-supplied execution details and hashes of explicitly selected files.
pub fn create_evidence_manifest(
    repository_path: &Path,
    input: &EvidenceManifestInput,
) -> Result<EvidenceManifest, String> {
    if input.artifact_paths.iter().any(|path| !nonempty(path)) {
        return Err("Evidence manifest is invalid".into());
    }
    let mut manifest = EvidenceManifest {
        version: 1,
        source_fingerprint: input.source_fingerprint.clone(),
        run_id: input.run_id.clone(),
        task: input.task.clone(),
        tool: input.tool.clone(),
        command: input.command.clone(),
        result: input.result.clone(),
        artifacts: Vec::with_capacity(input.artifact_paths.len()),
    };
    validate_manifest(&manifest)?;
    let root = resolved_repository(repository_path)?;
    if working_tree_fingerprint(&root)? != manifest.source_fingerprint {
        return Err("Source does not match the recorded execution fingerprint".into());
    }
    for selected_path in &input.artifact_paths {
        let path = absolute_lexical(&root, Path::new(selected_path))?;
        let path_text = path
            .to_str()
            .ok_or_else(|| "Evidence artifact path is not valid Unicode".to_owned())?
            .to_owned();
        manifest.artifacts.push(EvidenceArtifact {
            sha256: sha256_file(&path)?,
            path: path_text,
        });
    }
    if working_tree_fingerprint(&root)? != manifest.source_fingerprint {
        return Err("Source changed while recording artifact evidence".into());
    }
    Ok(manifest)
}

fn escaped_path(path: &str) -> String {
    let mut escaped = String::new();
    for character in path.chars() {
        let encoded = character.escape_default().to_string();
        if escaped.len() + encoded.len() > 512 {
            escaped.push_str("…");
            break;
        }
        escaped.push_str(&encoded);
    }
    escaped
}

/// Checks source and artifact freshness; a fresh result does not authenticate or authorize the evidence.
pub fn check_evidence_manifest(
    repository_path: &Path,
    value: Value,
) -> Result<EvidenceManifestCheck, String> {
    let manifest: EvidenceManifest = match serde_json::from_value(value) {
        Ok(manifest) => manifest,
        Err(_) => {
            return Ok(EvidenceManifestCheck::Stale(
                "Evidence manifest is invalid".into(),
            ));
        }
    };
    if validate_manifest(&manifest).is_err() {
        return Ok(EvidenceManifestCheck::Stale(
            "Evidence manifest is invalid".into(),
        ));
    }
    let root = resolved_repository(repository_path)?;
    if working_tree_fingerprint(&root)? != manifest.source_fingerprint {
        return Ok(EvidenceManifestCheck::Stale(
            "Evidence source is stale".into(),
        ));
    }
    for artifact in &manifest.artifacts {
        let path = Path::new(&artifact.path);
        match sha256_file(path) {
            Ok(actual) if actual == artifact.sha256 => {}
            Ok(_) => {
                return Ok(EvidenceManifestCheck::Stale(format!(
                    "Evidence artifact changed: {}",
                    escaped_path(&artifact.path)
                )));
            }
            Err(_) => {
                return Ok(EvidenceManifestCheck::Stale(format!(
                    "Evidence artifact unavailable: {}",
                    escaped_path(&artifact.path)
                )));
            }
        }
    }
    if working_tree_fingerprint(&root)? != manifest.source_fingerprint {
        return Ok(EvidenceManifestCheck::Stale(
            "Evidence source changed during verification".into(),
        ));
    }
    Ok(EvidenceManifestCheck::Fresh)
}

/// Parses and validates an untrusted JSON representation of an evidence manifest.
pub fn parse_evidence_manifest(value: Value) -> Result<EvidenceManifest, String> {
    let manifest: EvidenceManifest =
        serde_json::from_value(value).map_err(|_| "Evidence manifest is invalid".to_owned())?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source_snapshot::working_tree_fingerprint;
    use std::fs;
    use std::process::Command;
    use tempfile::TempDir;

    fn fixture() -> (TempDir, PathBuf, EvidenceManifestInput) {
        let directory = tempfile::tempdir().expect("temporary repository");
        let root = directory.path().to_path_buf();
        assert!(
            Command::new("git")
                .arg("init")
                .arg("-q")
                .arg(&root)
                .status()
                .unwrap()
                .success()
        );
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(&root)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.test",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "init"
                ])
                .status()
                .unwrap()
                .success()
        );
        fs::write(root.join(".gitignore"), "artifact.bin\n").unwrap();
        fs::write(root.join("artifact.bin"), "first").unwrap();
        let source_fingerprint = working_tree_fingerprint(&root).expect("fingerprint");
        let input = EvidenceManifestInput {
            source_fingerprint,
            run_id: "run-1".into(),
            task: "build".into(),
            tool: EvidenceTool {
                name: "gradle".into(),
                version: "8".into(),
            },
            command: EvidenceCommand {
                file: "gradle".into(),
                args: vec!["build".into()],
            },
            result: EvidenceResult { exit_code: 0 },
            artifact_paths: vec!["artifact.bin".into()],
        };
        (directory, root, input)
    }

    #[test]
    fn detects_changed_artifacts_and_source_independently() {
        let (_directory, root, input) = fixture();
        let manifest = create_evidence_manifest(&root, &input).expect("evidence");
        let value = serde_json::to_value(&manifest).unwrap();
        assert_eq!(
            check_evidence_manifest(&root, value.clone()).unwrap(),
            EvidenceManifestCheck::Fresh
        );
        fs::write(root.join("artifact.bin"), "different").unwrap();
        assert!(matches!(
            check_evidence_manifest(&root, value.clone()).unwrap(),
            EvidenceManifestCheck::Stale(message) if message.contains("artifact changed")
        ));
        fs::write(root.join("source.kt"), "changed").unwrap();
        assert!(matches!(
            check_evidence_manifest(&root, value).unwrap(),
            EvidenceManifestCheck::Stale(message) if message.contains("source is stale")
        ));
    }

    #[test]
    fn rejects_stale_creation_and_invalid_schema() {
        let (_directory, root, mut input) = fixture();
        input.source_fingerprint = "0".repeat(40);
        assert!(
            create_evidence_manifest(&root, &input)
                .unwrap_err()
                .contains("Source does not match")
        );
        let invalid = serde_json::json!({
            "version": 1, "sourceFingerprint": "source", "runId": "run", "task": "build",
            "tool": {"name": "gradle", "version": "8"}, "command": {"file": "gradle", "args": []},
            "result": {"exitCode": 0}, "artifacts": [{"path": "artifact.bin", "sha256": "bad"}]
        });
        assert!(matches!(
            check_evidence_manifest(&root, invalid).unwrap(),
            EvidenceManifestCheck::Stale(message) if message == "Evidence manifest is invalid"
        ));
    }

    #[test]
    fn records_explicit_absolute_artifact_paths_and_reports_unavailable_paths() {
        let (_directory, root, mut input) = fixture();
        input.artifact_paths = vec![root.join("artifact.bin").to_string_lossy().into_owned()];
        let manifest = create_evidence_manifest(&root, &input).unwrap();
        assert!(Path::new(&manifest.artifacts[0].path).is_absolute());
        let missing = serde_json::json!({
            "version": 1, "sourceFingerprint": input.source_fingerprint, "runId": "run", "task": "build",
            "tool": {"name": "gradle", "version": "8"}, "command": {"file": "gradle", "args": []},
            "result": {"exitCode": 0}, "artifacts": [{"path": root.join("missing").to_string_lossy(), "sha256": "0".repeat(64)}]
        });
        assert!(matches!(
            check_evidence_manifest(&root, missing).unwrap(),
            EvidenceManifestCheck::Stale(message) if message.contains("artifact unavailable")
        ));
    }
}
