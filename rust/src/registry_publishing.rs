//! Reviewed, digest-bound registry publication with authorization before effects.

use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use url::Url;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RegistryProvider {
    Npm,
    MavenCentral,
    CratesIo,
    Container,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RegistryPublicationPlan {
    pub provider: RegistryProvider,
    pub package_name: String,
    pub version: String,
    pub destination: String,
    pub artifact_path: PathBuf,
    pub artifact_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RegistryPublicationOutcome {
    Published,
    Denied,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RegistryPublicationResult {
    pub plan: RegistryPublicationPlan,
    pub outcome: RegistryPublicationOutcome,
    pub remote_reference: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RegistryPublishReceipt {
    pub remote_reference: Option<String>,
}

pub trait RegistryPublicationRuntime {
    fn authorize(&mut self, plan: &RegistryPublicationPlan) -> Result<bool, String>;
    fn publish(&mut self, plan: &RegistryPublicationPlan)
    -> Result<RegistryPublishReceipt, String>;
}

fn valid_url(value: &str, max_len: usize) -> bool {
    value.len() <= max_len && Url::parse(value).is_ok()
}

fn resolve_artifact(
    repository_path: &Path,
    artifact_path: &Path,
) -> Result<(PathBuf, PathBuf), String> {
    if repository_path.as_os_str().is_empty() || artifact_path.as_os_str().is_empty() {
        return Err("Repository and artifact paths are required".into());
    }
    let root = fs::canonicalize(repository_path)
        .map_err(|_| "Could not resolve publication repository".to_owned())?;
    let candidate = if artifact_path.is_absolute() {
        artifact_path.to_owned()
    } else {
        root.join(artifact_path)
    };
    let artifact = fs::canonicalize(candidate)
        .map_err(|_| "Could not resolve publication artifact".to_owned())?;
    if !artifact.starts_with(&root) {
        return Err("Publication artifact must resolve inside the repository".into());
    }
    Ok((root, artifact))
}

fn artifact_hash(path: &Path) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| "Could not inspect publication artifact".to_owned())?;
    if !metadata.file_type().is_file() {
        return Err("Publication artifact must be a regular non-symlink file".into());
    }
    let mut file =
        File::open(path).map_err(|_| "Could not read publication artifact".to_owned())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Could not read publication artifact".to_owned())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Creates the reviewed plan without requesting credentials or publishing.
pub fn plan_registry_publication(
    provider: RegistryProvider,
    package_name: &str,
    version: &str,
    destination: &str,
    repository_path: &Path,
    artifact_path: &Path,
) -> Result<RegistryPublicationPlan, String> {
    let package_name = package_name.trim();
    let version = version.trim();
    if package_name.is_empty()
        || package_name.len() > 256
        || version.is_empty()
        || version.len() > 128
    {
        return Err("Invalid publication package name or version".into());
    }
    if !valid_url(destination, 2048) {
        return Err("Invalid publication destination URL".into());
    }
    let (_, resolved_artifact) = resolve_artifact(repository_path, artifact_path)?;
    let artifact_sha256 = artifact_hash(&resolved_artifact)?;
    Ok(RegistryPublicationPlan {
        provider,
        package_name: package_name.to_owned(),
        version: version.to_owned(),
        destination: destination.to_owned(),
        artifact_path: resolved_artifact,
        artifact_sha256,
    })
}

fn validate_plan(plan: &RegistryPublicationPlan) -> Result<(), String> {
    if plan.package_name.is_empty()
        || plan.package_name.len() > 256
        || plan.version.is_empty()
        || plan.version.len() > 128
        || !valid_url(&plan.destination, 2048)
        || plan.artifact_sha256.len() != 64
        || !plan
            .artifact_sha256
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Invalid registry publication plan".into());
    }
    Ok(())
}

/// Publishes one validated plan. A publish failure is ambiguous and is never retried.
pub fn publish_registry_artifact<R: RegistryPublicationRuntime>(
    plan: &RegistryPublicationPlan,
    runtime: &mut R,
) -> Result<RegistryPublicationResult, String> {
    validate_plan(plan)?;
    if artifact_hash(&plan.artifact_path)? != plan.artifact_sha256 {
        return Err("Publication artifact changed after planning".into());
    }
    if !runtime
        .authorize(plan)
        .map_err(|_| "Registry publication authorization failed".to_owned())?
    {
        return Ok(RegistryPublicationResult {
            plan: plan.clone(),
            outcome: RegistryPublicationOutcome::Denied,
            remote_reference: None,
        });
    }
    match runtime.publish(plan) {
        Ok(receipt) => {
            if artifact_hash(&plan.artifact_path).ok().as_deref()
                != Some(plan.artifact_sha256.as_str())
            {
                return Ok(RegistryPublicationResult {
                    plan: plan.clone(),
                    outcome: RegistryPublicationOutcome::Unknown,
                    remote_reference: None,
                });
            }
            Ok(RegistryPublicationResult {
                plan: plan.clone(),
                outcome: RegistryPublicationOutcome::Published,
                remote_reference: receipt.remote_reference,
            })
        }
        Err(_) => Ok(RegistryPublicationResult {
            plan: plan.clone(),
            outcome: RegistryPublicationOutcome::Unknown,
            remote_reference: None,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    struct Runtime {
        authorized: bool,
        publish_error: bool,
        calls: usize,
        mutate: bool,
    }
    impl RegistryPublicationRuntime for Runtime {
        fn authorize(&mut self, _: &RegistryPublicationPlan) -> Result<bool, String> {
            self.calls += 1;
            Ok(self.authorized)
        }
        fn publish(
            &mut self,
            plan: &RegistryPublicationPlan,
        ) -> Result<RegistryPublishReceipt, String> {
            self.calls += 1;
            if self.mutate {
                fs::write(&plan.artifact_path, b"changed").unwrap();
            }
            if self.publish_error {
                Err("secret and untrusted error".into())
            } else {
                Ok(RegistryPublishReceipt {
                    remote_reference: Some("pkg@1.2.3".into()),
                })
            }
        }
    }
    fn plan(root: &Path) -> RegistryPublicationPlan {
        fs::write(root.join("package.tgz"), b"immutable package bytes").unwrap();
        plan_registry_publication(
            RegistryProvider::Npm,
            " @example/package ",
            " 1.2.3 ",
            "https://registry.npmjs.org/",
            root,
            Path::new("package.tgz"),
        )
        .unwrap()
    }

    #[test]
    fn binds_reviewed_destination_version_and_digest_and_authorizes_first() {
        let root = tempdir().unwrap();
        let plan = plan(root.path());
        let mut runtime = Runtime {
            authorized: true,
            publish_error: false,
            calls: 0,
            mutate: false,
        };
        let result = publish_registry_artifact(&plan, &mut runtime).unwrap();
        assert_eq!(result.outcome, RegistryPublicationOutcome::Published);
        assert_eq!(result.plan.destination, "https://registry.npmjs.org/");
        assert_eq!(result.plan.version, "1.2.3");
        assert_eq!(result.plan.artifact_sha256, plan.artifact_sha256);
        assert_eq!(result.remote_reference.as_deref(), Some("pkg@1.2.3"));
        assert_eq!(runtime.calls, 2);
    }

    #[test]
    fn denies_without_publish_and_marks_uncertain_or_mutated_publish_unknown() {
        let root = tempdir().unwrap();
        let plan = plan(root.path());
        let mut denied = Runtime {
            authorized: false,
            publish_error: false,
            calls: 0,
            mutate: false,
        };
        assert_eq!(
            publish_registry_artifact(&plan, &mut denied)
                .unwrap()
                .outcome,
            RegistryPublicationOutcome::Denied
        );
        assert_eq!(denied.calls, 1);
        let mut uncertain = Runtime {
            authorized: true,
            publish_error: true,
            calls: 0,
            mutate: false,
        };
        assert_eq!(
            publish_registry_artifact(&plan, &mut uncertain)
                .unwrap()
                .outcome,
            RegistryPublicationOutcome::Unknown
        );
        assert_eq!(uncertain.calls, 2);
        let mut changed = Runtime {
            authorized: true,
            publish_error: false,
            calls: 0,
            mutate: true,
        };
        assert_eq!(
            publish_registry_artifact(&plan, &mut changed)
                .unwrap()
                .outcome,
            RegistryPublicationOutcome::Unknown
        );
    }

    #[test]
    fn plan_rejects_outside_artifacts_and_publish_rejects_changed_bytes() {
        let root = tempdir().unwrap();
        let plan = plan(root.path());
        assert!(
            plan_registry_publication(
                RegistryProvider::CratesIo,
                "pkg",
                "1",
                "https://crates.io",
                root.path(),
                Path::new("../outside")
            )
            .is_err()
        );
        fs::write(&plan.artifact_path, b"changed").unwrap();
        let mut runtime = Runtime {
            authorized: true,
            publish_error: false,
            calls: 0,
            mutate: false,
        };
        assert!(
            publish_registry_artifact(&plan, &mut runtime)
                .unwrap_err()
                .contains("changed after planning")
        );
        assert_eq!(runtime.calls, 0);
    }
}
