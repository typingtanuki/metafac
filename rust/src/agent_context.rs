//! Explicitly selected repository context snapshots and freshness checks.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAX_CONTEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentContextInput {
    pub path: String,
    pub required: Option<bool>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentContextEntry {
    pub path: String,
    pub required: bool,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct AgentContextManifest {
    pub version: u8,
    pub inputs: Vec<AgentContextEntry>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct AgentContextFreshnessEntry {
    pub path: String,
    pub status: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct AgentContextFreshness {
    pub status: String,
    pub inputs: Vec<AgentContextFreshnessEntry>,
}

fn repository_root(root: &Path) -> Result<PathBuf, String> {
    if root.as_os_str().is_empty() || root.to_string_lossy().trim().is_empty() {
        return Err("Agent context repository path is required".into());
    }
    fs::canonicalize(root).map_err(|_| "Could not resolve agent context repository".into())
}

fn selected_path(root: &Path, selected: &str) -> Result<PathBuf, String> {
    let path = Path::new(selected);
    if selected.trim().is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("Agent context paths must be unique repository-relative paths".into());
    }
    let candidate = root.join(path);
    let resolved = match fs::canonicalize(&candidate) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(candidate),
        Err(error) => return Err(error.to_string()),
    };
    if !resolved.starts_with(root) {
        return Err(format!("Agent context path escapes repository: {selected}"));
    }
    Ok(resolved)
}

fn digest(root: &Path, selected: &str) -> Result<Option<String>, String> {
    let path = selected_path(root, selected)?;
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if metadata.file_type().is_symlink() {
        return match fs::canonicalize(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            _ => Err(format!(
                "Agent context file is not a bounded regular file: {selected}"
            )),
        };
    }
    if !metadata.file_type().is_file() || metadata.len() > MAX_CONTEXT_FILE_BYTES {
        return Err(format!(
            "Agent context file is not a bounded regular file: {selected}"
        ));
    }
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 16 * 1024];
    let mut total = 0u64;
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > MAX_CONTEXT_FILE_BYTES {
            return Err(format!(
                "Agent context file is not a bounded regular file: {selected}"
            ));
        }
        hash.update(&buffer[..count]);
    }
    Ok(Some(format!("{:x}", hash.finalize())))
}

/// Hashes only explicitly selected, repository-contained regular files.
pub fn create_agent_context_manifest(
    root: &Path,
    inputs: &[AgentContextInput],
) -> Result<AgentContextManifest, String> {
    let root = repository_root(root)?;
    let mut seen = std::collections::HashSet::new();
    let mut entries = Vec::with_capacity(inputs.len());
    for input in inputs {
        if !seen.insert(input.path.clone()) {
            return Err("Agent context paths must be unique repository-relative paths".into());
        }
        let sha256 = digest(&root, &input.path)?;
        entries.push(AgentContextEntry {
            path: input.path.clone(),
            required: input.required.unwrap_or(true),
            status: if sha256.is_some() {
                "available"
            } else {
                "missing"
            }
            .into(),
            sha256,
        });
    }
    Ok(AgentContextManifest {
        version: 1,
        inputs: entries,
    })
}

/// Rechecks paths and reports current, changed, or missing evidence independently.
pub fn check_agent_context_freshness(
    root: &Path,
    manifest: &AgentContextManifest,
) -> Result<AgentContextFreshness, String> {
    if manifest.version != 1 {
        return Err("Unsupported or malformed agent context manifest".into());
    }
    let root = repository_root(root)?;
    let mut entries = Vec::with_capacity(manifest.inputs.len());
    for input in &manifest.inputs {
        let current = digest(&root, &input.path)?;
        let status = if current.is_none() {
            "missing"
        } else if input.status == "available" && current == input.sha256 {
            "current"
        } else {
            "changed"
        };
        entries.push(AgentContextFreshnessEntry {
            path: input.path.clone(),
            status: status.into(),
        });
    }
    let stale = entries.iter().any(|entry| entry.status == "changed");
    let incomplete = manifest
        .inputs
        .iter()
        .zip(&entries)
        .any(|(input, current)| {
            input.required && (input.status == "missing" || current.status != "current")
        });
    Ok(AgentContextFreshness {
        status: if stale {
            "stale"
        } else if incomplete {
            "incomplete"
        } else {
            "current"
        }
        .into(),
        inputs: entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn selected_hash_and_stale_and_missing_are_distinguished() {
        let directory = tempdir().unwrap();
        fs::write(directory.path().join("policy"), "one").unwrap();
        let manifest = create_agent_context_manifest(
            directory.path(),
            &[
                AgentContextInput {
                    path: "policy".into(),
                    required: None,
                },
                AgentContextInput {
                    path: "optional".into(),
                    required: Some(false),
                },
            ],
        )
        .unwrap();
        assert_eq!(manifest.inputs[0].sha256.as_ref().unwrap().len(), 64);
        assert_eq!(
            check_agent_context_freshness(directory.path(), &manifest)
                .unwrap()
                .status,
            "current"
        );
        fs::write(directory.path().join("policy"), "two").unwrap();
        assert_eq!(
            check_agent_context_freshness(directory.path(), &manifest)
                .unwrap()
                .status,
            "stale"
        );
    }

    #[test]
    fn rejects_escape_duplicate_and_oversized_files() {
        let directory = tempdir().unwrap();
        assert!(
            create_agent_context_manifest(
                directory.path(),
                &[AgentContextInput {
                    path: "../x".into(),
                    required: None
                }]
            )
            .is_err()
        );
        assert!(
            create_agent_context_manifest(
                directory.path(),
                &[
                    AgentContextInput {
                        path: "x".into(),
                        required: None
                    },
                    AgentContextInput {
                        path: "x".into(),
                        required: None
                    }
                ]
            )
            .is_err()
        );
        fs::write(
            directory.path().join("large"),
            vec![0; MAX_CONTEXT_FILE_BYTES as usize + 1],
        )
        .unwrap();
        assert!(
            create_agent_context_manifest(
                directory.path(),
                &[AgentContextInput {
                    path: "large".into(),
                    required: None
                }]
            )
            .is_err()
        );
    }
}
