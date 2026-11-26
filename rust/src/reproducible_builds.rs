//! Compares artifacts built independently from one pinned source revision.

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

const HASH_BUFFER_SIZE: usize = 64 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReproducibleBuildAttempt {
    pub source_revision: String,
    pub workspace_path: PathBuf,
    pub artifact_path: PathBuf,
    pub toolchain: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReproducibleBuildArtifact {
    pub path: PathBuf,
    pub sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReproducibleBuildResult {
    pub reproducible: bool,
    pub source_revision: String,
    pub artifacts: Vec<ReproducibleBuildArtifact>,
    pub toolchains: Vec<BTreeMap<String, String>>,
    pub known_nondeterminism: Vec<String>,
}

/// Builder is supplied by the caller; attempts must use independent workspaces.
pub trait ReproducibleBuildRuntime {
    fn build(&self, attempt: u8) -> Result<ReproducibleBuildAttempt, String>;
}

fn valid_revision(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn digest_artifact(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|_| "Could not read build artifact".to_owned())?;
    let before = file
        .metadata()
        .map_err(|_| "Could not inspect build artifact".to_owned())?;
    if !before.is_file() {
        return Err("Build output must be a regular artifact file".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; HASH_BUFFER_SIZE];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| "Could not read build artifact".to_owned())?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    let after = file
        .metadata()
        .map_err(|_| "Could not inspect build artifact".to_owned())?;
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("Build artifact changed while hashing".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}

/// Performs two builds and compares the pinned revision, toolchains, and artifact digests.
pub fn verify_reproducible_build(
    source_revision: &str,
    known_nondeterminism: &[String],
    runtime: &impl ReproducibleBuildRuntime,
) -> Result<ReproducibleBuildResult, String> {
    if !valid_revision(source_revision) {
        return Err("Invalid pinned source revision".into());
    }
    if known_nondeterminism
        .iter()
        .any(|entry| entry.trim().is_empty())
    {
        return Err("Known nondeterminism entries must be non-empty strings".into());
    }
    let mut unique = std::collections::HashSet::new();
    if known_nondeterminism
        .iter()
        .any(|entry| !unique.insert(entry))
    {
        return Err("Known nondeterminism entries must be unique".into());
    }
    let attempts = [runtime.build(1)?, runtime.build(2)?];
    for attempt in &attempts {
        if !valid_revision(&attempt.source_revision)
            || !attempt
                .source_revision
                .eq_ignore_ascii_case(source_revision)
        {
            return Err("Build attempt used a different pinned source revision".into());
        }
        if attempt.workspace_path.as_os_str().is_empty()
            || attempt.artifact_path.as_os_str().is_empty()
            || attempt.toolchain.is_empty()
            || attempt
                .toolchain
                .values()
                .any(|value| value.trim().is_empty())
        {
            return Err("Invalid reproducible build attempt".into());
        }
    }
    let workspaces = [
        fs::canonicalize(&attempts[0].workspace_path)
            .map_err(|_| "Could not resolve build workspace".to_owned())?,
        fs::canonicalize(&attempts[1].workspace_path)
            .map_err(|_| "Could not resolve build workspace".to_owned())?,
    ];
    if workspaces[0] == workspaces[1] {
        return Err("Reproducibility builds require distinct isolated workspaces".into());
    }
    let mut artifacts = Vec::with_capacity(2);
    for attempt in &attempts {
        let path = fs::canonicalize(&attempt.artifact_path)
            .map_err(|_| "Could not resolve build artifact".to_owned())?;
        if !fs::metadata(&path)
            .map(|info| info.is_file())
            .unwrap_or(false)
        {
            return Err("Build output must be a regular artifact file".into());
        }
        artifacts.push(ReproducibleBuildArtifact {
            sha256: digest_artifact(&path)?,
            path,
        });
    }
    let reproducible = attempts[0].toolchain == attempts[1].toolchain
        && artifacts[0].sha256 == artifacts[1].sha256;
    Ok(ReproducibleBuildResult {
        reproducible,
        source_revision: source_revision.to_ascii_lowercase(),
        artifacts,
        toolchains: attempts
            .into_iter()
            .map(|attempt| attempt.toolchain)
            .collect(),
        known_nondeterminism: known_nondeterminism.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct FixtureRuntime {
        attempts: Mutex<[ReproducibleBuildAttempt; 2]>,
    }
    impl ReproducibleBuildRuntime for FixtureRuntime {
        fn build(&self, attempt: u8) -> Result<ReproducibleBuildAttempt, String> {
            Ok(self.attempts.lock().unwrap()[usize::from(attempt - 1)].clone())
        }
    }

    #[test]
    fn compares_pinned_revision_isolated_outputs_and_toolchains() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("one");
        let second = root.path().join("two");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        let a = first.join("artifact");
        let b = second.join("artifact");
        fs::write(&a, b"same").unwrap();
        fs::write(&b, b"same").unwrap();
        let revision = "a".repeat(40);
        let attempt = |workspace_path: &Path, artifact_path: &Path| ReproducibleBuildAttempt {
            source_revision: revision.clone(),
            workspace_path: workspace_path.into(),
            artifact_path: artifact_path.into(),
            toolchain: BTreeMap::from([("rustc".into(), "1.80".into())]),
        };
        let runtime = FixtureRuntime {
            attempts: Mutex::new([attempt(&first, &a), attempt(&second, &b)]),
        };
        let result = verify_reproducible_build(&revision, &[], &runtime).unwrap();
        assert!(result.reproducible);
        assert_eq!(result.artifacts[0].sha256, result.artifacts[1].sha256);
        let mut attempts = runtime.attempts.lock().unwrap();
        attempts[1].workspace_path = first;
        drop(attempts);
        assert!(
            verify_reproducible_build(&revision, &[], &runtime)
                .unwrap_err()
                .contains("distinct isolated workspaces")
        );
    }
}
