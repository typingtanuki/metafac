//! Digest-bound Cosign signing and verification for repository artifacts and pinned images.

use crate::command_output::{CommandOutput, CommandOutputOptions, CommandRunner};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

pub const DEFAULT_ARTIFACT_SIGNATURE_TIMEOUT_MS: u64 = 300_000;
pub const MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS: u64 = 300_000;
pub const AUTHORIZATION_TIMEOUT_MS: u64 = 30_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ArtifactSignatureTrust {
    PublicKey {
        public_key_path: String,
    },
    Keyless {
        certificate_identity: String,
        oidc_issuer: String,
    },
}

#[derive(Clone, Debug)]
pub enum SignArtifactOptions {
    Blob {
        repository_path: PathBuf,
        artifact_path: String,
        bundle_path: String,
        timeout_ms: Option<u64>,
    },
    Container {
        repository_path: PathBuf,
        image_reference: String,
        timeout_ms: Option<u64>,
    },
}

#[derive(Clone, Debug)]
pub enum VerifyArtifactSignatureOptions {
    Blob {
        repository_path: PathBuf,
        artifact_path: String,
        bundle_path: String,
        trust: ArtifactSignatureTrust,
        timeout_ms: Option<u64>,
    },
    Container {
        repository_path: PathBuf,
        image_reference: String,
        trust: ArtifactSignatureTrust,
        timeout_ms: Option<u64>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ArtifactSigningAuthorizationRequest {
    Blob {
        path: String,
        sha256: String,
        bundle_path: String,
    },
    Container {
        image_reference: String,
        digest: String,
    },
}

/// The host-owned callback runs on a worker thread and receives the caller's authorization deadline.
/// It may outlive a timeout; its late result is discarded and signing is never retried.
pub trait ArtifactSigningAuthorizer: Send + Sync + 'static {
    fn authorize(
        &self,
        request: &ArtifactSigningAuthorizationRequest,
        timeout: Duration,
    ) -> Result<bool, String>;
}
impl<F> ArtifactSigningAuthorizer for F
where
    F: Fn(&ArtifactSigningAuthorizationRequest, Duration) -> Result<bool, String>
        + Send
        + Sync
        + 'static,
{
    fn authorize(
        &self,
        request: &ArtifactSigningAuthorizationRequest,
        timeout: Duration,
    ) -> Result<bool, String> {
        self(request, timeout)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactSigningResult {
    pub kind: String,
    pub artifact: String,
    pub artifact_sha256: String,
    pub bundle_path: Option<String>,
    pub bundle_sha256: Option<String>,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactSignatureVerificationResult {
    pub kind: String,
    pub artifact: String,
    pub artifact_sha256: String,
    pub signature_verified: bool,
    pub summary: String,
    pub diagnostics: Vec<String>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn text(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.chars().any(|c| matches!(c, '\0' | '\r' | '\n')) {
        Err(format!(
            "{label} is required and cannot contain NUL characters or line breaks"
        ))
    } else {
        Ok(())
    }
}
fn timeout(value: Option<u64>) -> Result<u64, String> {
    let n = value.unwrap_or(DEFAULT_ARTIFACT_SIGNATURE_TIMEOUT_MS);
    if !(1_000..=MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS).contains(&n) {
        return Err(format!(
            "Artifact signature timeout must be between 1000 and {MAX_ARTIFACT_SIGNATURE_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(n)
}
fn root(path: &Path) -> Result<PathBuf, String> {
    text(&path.to_string_lossy(), "Repository path")?;
    fs::canonicalize(path).map_err(|_| "Repository path is unavailable".into())
}
fn within(root: &Path, path: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}
fn validate_relative(path: &str, label: &str) -> Result<(), String> {
    text(path, label)?;
    if Path::new(path).is_absolute()
        || Path::new(path).components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{label} must be repository-relative and cannot escape the repository"
        ));
    }
    Ok(())
}
fn contained(root: &Path, selected: &str, label: &str) -> Result<PathBuf, String> {
    text(selected, label)?;
    let candidate = if Path::new(selected).is_absolute() {
        PathBuf::from(selected)
    } else {
        root.join(selected)
    };
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("{label} is missing or unreadable"))?;
    if !metadata.file_type().is_file() {
        return Err(format!("{label} must be a regular file"));
    }
    let resolved =
        fs::canonicalize(candidate).map_err(|_| format!("{label} is missing or unreadable"))?;
    if !within(root, &resolved) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    Ok(resolved)
}
fn new_bundle(root: &Path, selected: &str) -> Result<PathBuf, String> {
    validate_relative(selected, "Signature bundle output path")?;
    if Path::new(selected)
        .components()
        .next()
        .is_some_and(|part| part.as_os_str() == ".git")
    {
        return Err("Signature bundle output path must be outside .git".into());
    }
    let target = root.join(selected);
    let parent = target
        .parent()
        .ok_or("Signature bundle parent must exist inside the repository")?;
    let parent = fs::canonicalize(parent)
        .map_err(|_| "Signature bundle parent must exist inside the repository")?;
    if !within(root, &parent) {
        return Err("Signature bundle parent must exist inside the repository".into());
    }
    let target = parent.join(
        target
            .file_name()
            .ok_or("Invalid signature bundle output path")?,
    );
    if fs::symlink_metadata(&target).is_ok() {
        return Err("Signature bundle output path already exists".into());
    }
    Ok(target)
}
fn hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "Artifact is unreadable".to_owned())?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 32 * 1024];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Artifact is unreadable".to_owned())?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
fn stable_hash(path: &Path) -> Result<String, String> {
    let before = fs::metadata(path).map_err(|_| "Artifact is unreadable".to_owned())?;
    let value = hash(path)?;
    let after_value = hash(path)?;
    let after = fs::metadata(path).map_err(|_| "Artifact is unreadable".to_owned())?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || value != after_value
    {
        return Err("Artifact changed while its digest was being calculated".into());
    }
    Ok(value)
}
fn image_digest(reference: &str) -> Result<&str, String> {
    text(reference, "Container image reference")?;
    let digest = reference
        .rsplit_once("@sha256:")
        .filter(|(prefix, d)| {
            !prefix.contains('@')
                && d.len() == 64
                && d.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
        .map(|(_, d)| d);
    digest.ok_or_else(|| {
        "Container image reference must be pinned to a lowercase SHA-256 digest".into()
    })
}
fn validate_trust(trust: &ArtifactSignatureTrust) -> Result<(), String> {
    match trust {
        ArtifactSignatureTrust::PublicKey { public_key_path } => {
            text(public_key_path, "Public key path")
        }
        ArtifactSignatureTrust::Keyless {
            certificate_identity,
            oidc_issuer,
        } => {
            text(
                certificate_identity,
                "Expected keyless certificate identity",
            )?;
            text(oidc_issuer, "Expected keyless OIDC issuer")
        }
    }
}
fn run(
    runner: &dyn CommandRunner,
    args: Vec<String>,
    root: &Path,
    ms: u64,
) -> Result<CommandOutput, String> {
    runner
        .run(&CommandOutputOptions {
            file: "cosign".into(),
            args,
            cwd: root.to_owned(),
            timeout_ms: Some(ms),
            tail_lines: Some(30),
            print_tail: false,
        })
        .map_err(|_| "Cosign command could not be prepared".into())
}
fn command_fields(command: &CommandOutput) -> (Option<PathBuf>, Option<usize>) {
    (Some(command.output_file.clone()), Some(command.line_count))
}
static SECRET_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)(authorization|token|password|secret|credential|private[_-]?key|api[_-]?key|access[_-]?key|client[_-]?secret|bearer)(?:\s*[:=]\s*|\s+).*$").expect("static secret pattern is valid")
});
static USERINFO_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)([a-z][a-z0-9+.-]*://)[^/@\s]+:[^/@\s]+@")
        .expect("static userinfo pattern is valid")
});
fn safe_diagnostics(command: &CommandOutput) -> Vec<String> {
    let secrets = &*SECRET_PATTERN;
    let userinfo = &*USERINFO_PATTERN;
    command
        .tail
        .iter()
        .skip(command.tail.len().saturating_sub(30))
        .map(|line| {
            let printable: String = line
                .chars()
                .filter(|c| !c.is_control())
                .take(2048)
                .collect();
            let without_userinfo = userinfo.replace_all(&printable, "$1[REDACTED]@");
            let sanitized = secrets.replace_all(&without_userinfo, "$1=[REDACTED]");
            if sanitized.chars().count() > 500 {
                format!("{}...", sanitized.chars().take(497).collect::<String>())
            } else {
                sanitized.into_owned()
            }
        })
        .collect()
}
fn signing_failure(command: &CommandOutput, ms: u64) -> String {
    if let Some(code) = &command.launch_error_code {
        return format!(
            "Cosign signing could not launch ({code}); no signature write was attempted"
        );
    }
    let why = if command.timed_out {
        format!("timed out after {ms} ms")
    } else {
        format!("exited with code {}", command.exit_code)
    };
    format!("Cosign signing {why}; remote signature state may be unknown")
}
static AUTHORIZATION_ACTIVE: AtomicUsize = AtomicUsize::new(0);
const MAX_PENDING_AUTHORIZATIONS: usize = 8;
struct AuthorizationWorkerGuard;
impl Drop for AuthorizationWorkerGuard {
    fn drop(&mut self) {
        AUTHORIZATION_ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}
fn authorize(
    request: ArtifactSigningAuthorizationRequest,
    authorizer: Arc<dyn ArtifactSigningAuthorizer>,
    timeout: Duration,
) -> Result<(), String> {
    if AUTHORIZATION_ACTIVE
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
            (count < MAX_PENDING_AUTHORIZATIONS).then_some(count + 1)
        })
        .is_err()
    {
        return Err(
            "Artifact-signing authorization capacity is exhausted; no signing command was invoked"
                .into(),
        );
    }
    let (sender, receiver) = mpsc::sync_channel(1);
    let worker = thread::Builder::new()
        .name("artifact-signing-authorization".into())
        .spawn(move || {
            let guard = AuthorizationWorkerGuard;
            let result = authorizer.authorize(&request, timeout);
            drop(guard);
            let _ = sender.send(result);
        });
    if worker.is_err() {
        AUTHORIZATION_ACTIVE.fetch_sub(1, Ordering::AcqRel);
        return Err("Artifact-signing authorization could not be started".into());
    }
    match receiver.recv_timeout(timeout) {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err("Artifact signing was not authorized".into()),
        Ok(Err(_)) => Err("Artifact-signing authorization failed".into()),
        Err(mpsc::RecvTimeoutError::Timeout) => Err("Artifact-signing authorization timed out; callback may still be running and no signing command was invoked".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("Artifact-signing authorization failed".into()),
    }
}

pub fn sign_artifact(
    options: &SignArtifactOptions,
    authorizer: Arc<dyn ArtifactSigningAuthorizer>,
    runner: &dyn CommandRunner,
) -> Result<ArtifactSigningResult, String> {
    sign_artifact_with_authorization_timeout(
        options,
        authorizer,
        runner,
        Duration::from_millis(AUTHORIZATION_TIMEOUT_MS),
    )
}

fn sign_artifact_with_authorization_timeout(
    options: &SignArtifactOptions,
    authorizer: Arc<dyn ArtifactSigningAuthorizer>,
    runner: &dyn CommandRunner,
    authorization_timeout: Duration,
) -> Result<ArtifactSigningResult, String> {
    let (repo, timeout_ms) = match options {
        SignArtifactOptions::Blob {
            repository_path,
            timeout_ms,
            ..
        }
        | SignArtifactOptions::Container {
            repository_path,
            timeout_ms,
            ..
        } => (root(repository_path)?, timeout(*timeout_ms)?),
    };
    match options {
        SignArtifactOptions::Container {
            image_reference, ..
        } => {
            let digest = image_digest(image_reference)?.to_owned();
            let request = ArtifactSigningAuthorizationRequest::Container {
                image_reference: image_reference.clone(),
                digest: digest.clone(),
            };
            authorize(request, authorizer.clone(), authorization_timeout)?;
            let command = run(
                runner,
                vec!["sign".into(), "--yes".into(), image_reference.clone()],
                &repo,
                timeout_ms,
            )?;
            if command.timed_out || command.launch_error_code.is_some() || command.exit_code != 0 {
                return Err(signing_failure(&command, timeout_ms));
            }
            let (output_file, line_count) = command_fields(&command);
            Ok(ArtifactSigningResult {
                kind: "container".into(),
                artifact: image_reference.clone(),
                artifact_sha256: digest,
                bundle_path: None,
                bundle_sha256: None,
                summary: "Container image signature created for the pinned digest".into(),
                output_file,
                line_count,
            })
        }
        SignArtifactOptions::Blob {
            artifact_path,
            bundle_path,
            ..
        } => {
            let artifact = contained(&repo, artifact_path, "Artifact")?;
            let bundle = new_bundle(&repo, bundle_path)?;
            if artifact == bundle {
                return Err("Artifact and signature bundle paths must be distinct".into());
            }
            let digest = stable_hash(&artifact)?;
            let relative_artifact = artifact
                .strip_prefix(&repo)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let relative_bundle = bundle
                .strip_prefix(&repo)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let request = ArtifactSigningAuthorizationRequest::Blob {
                path: relative_artifact.clone(),
                sha256: digest.clone(),
                bundle_path: relative_bundle.clone(),
            };
            authorize(request, authorizer.clone(), authorization_timeout)?;
            let temp = tempfile::Builder::new()
                .prefix("metafac-cosign-")
                .tempdir()
                .map_err(|_| "Could not create temporary signature directory")?;
            let temp_bundle = temp.path().join("artifact.bundle");
            let command = run(
                runner,
                vec![
                    "sign-blob".into(),
                    "--yes".into(),
                    "--bundle".into(),
                    temp_bundle.to_string_lossy().into_owned(),
                    artifact.to_string_lossy().into_owned(),
                ],
                &repo,
                timeout_ms,
            )?;
            if command.timed_out || command.launch_error_code.is_some() || command.exit_code != 0 {
                return Err(signing_failure(&command, timeout_ms));
            }
            if !fs::metadata(&temp_bundle).is_ok_and(|m| m.is_file()) {
                return Err("Cosign succeeded without creating a signature bundle".into());
            }
            let mut created = false;
            let copied = (|| -> Result<(), String> {
                let mut output = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&bundle)
                    .map_err(
                        |_| "Could not create signature bundle without overwriting existing output",
                    )?;
                created = true;
                std::io::copy(
                    &mut fs::File::open(&temp_bundle)
                        .map_err(|_| "Cosign signature bundle is unreadable")?,
                    &mut output,
                )
                .map_err(|_| "Could not retain signature bundle")?;
                output
                    .sync_all()
                    .map_err(|_| "Could not retain signature bundle")?;
                Ok(())
            })();
            if let Err(error) = copied {
                if created {
                    let _ = fs::remove_file(&bundle);
                }
                return Err(error);
            }
            let evidence = (|| -> Result<String, String> {
                if stable_hash(&artifact)? != digest {
                    return Err("Artifact changed during signing; generated signature evidence was discarded".into());
                }
                stable_hash(&bundle)
            })();
            let bundle_digest = match evidence {
                Ok(value) => value,
                Err(error) => {
                    let _ = fs::remove_file(&bundle);
                    return Err(error);
                }
            };
            let (output_file, line_count) = command_fields(&command);
            Ok(ArtifactSigningResult {
                kind: "blob".into(),
                artifact: relative_artifact,
                artifact_sha256: digest,
                bundle_path: Some(relative_bundle),
                bundle_sha256: Some(bundle_digest),
                summary: "Blob signature bundle created for the selected artifact digest".into(),
                output_file,
                line_count,
            })
        }
    }
}

pub fn verify_artifact_signature(
    options: &VerifyArtifactSignatureOptions,
    runner: &dyn CommandRunner,
) -> Result<ArtifactSignatureVerificationResult, String> {
    let (repo_path, timeout_ms, trust) = match options {
        VerifyArtifactSignatureOptions::Blob {
            repository_path,
            timeout_ms,
            trust,
            ..
        }
        | VerifyArtifactSignatureOptions::Container {
            repository_path,
            timeout_ms,
            trust,
            ..
        } => (repository_path, timeout(*timeout_ms)?, trust),
    };
    validate_trust(trust)?;
    let repo = root(repo_path)?;
    let (kind, artifact, selected, bundle) = match options {
        VerifyArtifactSignatureOptions::Container {
            image_reference, ..
        } => {
            let digest = image_digest(image_reference)?.to_owned();
            ("container", image_reference.clone(), digest, None)
        }
        VerifyArtifactSignatureOptions::Blob {
            artifact_path,
            bundle_path,
            ..
        } => {
            let a = contained(&repo, artifact_path, "Artifact")?;
            let b = contained(&repo, bundle_path, "Signature bundle")?;
            let digest = stable_hash(&a)?;
            let selected = a
                .strip_prefix(&repo)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            (
                "blob",
                a.to_string_lossy().into_owned(),
                digest,
                Some((b, selected)),
            )
        }
    };
    let artifact_digest = if kind == "container" {
        selected.clone()
    } else {
        selected
    };
    let (mut args, artifact_path) = if let Some((bundle, _)) = &bundle {
        (
            vec![
                "verify-blob".into(),
                "--bundle".into(),
                bundle.to_string_lossy().into_owned(),
            ],
            artifact.clone(),
        )
    } else {
        (vec!["verify".into()], artifact.clone())
    };
    match trust {
        ArtifactSignatureTrust::PublicKey { public_key_path } => {
            let key = contained(&repo, public_key_path, "Public key")?;
            args.extend(["--key".into(), key.to_string_lossy().into_owned()]);
        }
        ArtifactSignatureTrust::Keyless {
            certificate_identity,
            oidc_issuer,
        } => args.extend([
            "--certificate-identity".into(),
            certificate_identity.clone(),
            "--certificate-oidc-issuer".into(),
            oidc_issuer.clone(),
        ]),
    }
    args.push(artifact_path);
    let bundle_digest = bundle.as_ref().map(|(b, _)| stable_hash(b)).transpose()?;
    let artifact_file = bundle.as_ref().map(|_| PathBuf::from(&artifact));
    let command = run(runner, args, &repo, timeout_ms)?;
    if let Some((bundle_path, _)) = &bundle {
        if stable_hash(bundle_path)? != bundle_digest.unwrap()
            || stable_hash(artifact_file.as_ref().unwrap())? != artifact_digest
        {
            return Err("Artifact or signature bundle changed during verification; signature evidence was discarded".into());
        }
    }
    let verified =
        !command.timed_out && command.launch_error_code.is_none() && command.exit_code == 0;
    let reason = if command.timed_out {
        format!("timed out after {timeout_ms} ms")
    } else if let Some(code) = &command.launch_error_code {
        format!("could not launch ({code})")
    } else {
        format!("exited with code {}", command.exit_code)
    };
    let diagnostics = safe_diagnostics(&command);
    let (output_file, line_count) = command_fields(&command);
    Ok(ArtifactSignatureVerificationResult {
        kind: kind.into(),
        artifact: if kind == "blob" {
            bundle.unwrap().1
        } else {
            artifact
        },
        artifact_sha256: artifact_digest,
        signature_verified: verified,
        summary: if verified {
            "Cosign signature and pinned signer identity verified".into()
        } else {
            format!("Cosign signature verification failed ({reason})")
        },
        diagnostics,
        output_file,
        line_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: PathBuf::from("/tmp/cosign-test.log"),
            line_count: 1,
            tail: vec!["safe diagnostic".into()],
            timed_out: false,
            launch_error_code: None,
        }
    }
    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("artifact.tgz"), b"artifact").unwrap();
        fs::write(dir.path().join("bundle"), b"bundle").unwrap();
        fs::write(dir.path().join("key.pub"), b"key").unwrap();
        dir
    }
    #[test]
    fn signs_blob_only_after_digest_authorization_and_preserves_bundle() {
        let dir = fixture();
        let authorized = Arc::new(AtomicBool::new(false));
        let callback_authorized = Arc::clone(&authorized);
        let authorizer: Arc<dyn ArtifactSigningAuthorizer> = Arc::new(
            move |request: &ArtifactSigningAuthorizationRequest, _deadline| match request {
                ArtifactSigningAuthorizationRequest::Blob {
                    path,
                    sha256,
                    bundle_path,
                } => {
                    assert_eq!(path, "artifact.tgz");
                    assert_eq!(bundle_path, "artifact.bundle");
                    assert_eq!(sha256, &format!("{:x}", Sha256::digest(b"artifact")));
                    callback_authorized.store(true, Ordering::SeqCst);
                    Ok(true)
                }
                _ => panic!("unexpected authorization request"),
            },
        );
        let runner = |options: &CommandOutputOptions| {
            assert!(authorized.load(Ordering::SeqCst));
            assert_eq!(
                options.args[..3]
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>(),
                vec!["sign-blob", "--yes", "--bundle"]
            );
            fs::write(&options.args[3], b"signed bundle").unwrap();
            Ok(output(0))
        };
        let result = sign_artifact(
            &SignArtifactOptions::Blob {
                repository_path: dir.path().into(),
                artifact_path: "artifact.tgz".into(),
                bundle_path: "artifact.bundle".into(),
                timeout_ms: None,
            },
            authorizer,
            &runner,
        )
        .unwrap();
        assert_eq!(
            result.artifact_sha256,
            format!("{:x}", Sha256::digest(b"artifact"))
        );
        assert_eq!(
            fs::read(dir.path().join("artifact.bundle")).unwrap(),
            b"signed bundle"
        );
    }
    #[test]
    fn denial_does_not_invoke_signer_and_image_requires_pinned_digest() {
        let dir = fixture();
        let called = AtomicBool::new(false);
        let deny: Arc<dyn ArtifactSigningAuthorizer> =
            Arc::new(|_: &ArtifactSigningAuthorizationRequest, _| Ok(false));
        let runner = |_: &CommandOutputOptions| {
            called.store(true, Ordering::SeqCst);
            Ok(output(0))
        };
        let opts = SignArtifactOptions::Container {
            repository_path: dir.path().into(),
            image_reference: "registry/app:latest".into(),
            timeout_ms: None,
        };
        assert!(
            sign_artifact(&opts, Arc::clone(&deny), &runner)
                .unwrap_err()
                .contains("pinned")
        );
        let opts = SignArtifactOptions::Container {
            repository_path: dir.path().into(),
            image_reference: format!("registry/app@sha256:{}", "a".repeat(64)),
            timeout_ms: None,
        };
        assert!(
            sign_artifact(&opts, deny, &runner)
                .unwrap_err()
                .contains("not authorized")
        );
        assert!(!called.load(Ordering::SeqCst));
    }
    #[test]
    fn launch_and_remote_signing_failures_are_distinguished() {
        let dir = fixture();
        let auth: Arc<dyn ArtifactSigningAuthorizer> =
            Arc::new(|_: &ArtifactSigningAuthorizationRequest, _| Ok(true));
        let launch = |_: &CommandOutputOptions| {
            let mut c = output(1);
            c.launch_error_code = Some("ENOENT".into());
            Ok(c)
        };
        let options = SignArtifactOptions::Container {
            repository_path: dir.path().into(),
            image_reference: format!("registry/app@sha256:{}", "b".repeat(64)),
            timeout_ms: None,
        };
        assert!(
            sign_artifact(&options, Arc::clone(&auth), &launch)
                .unwrap_err()
                .contains("no signature write was attempted")
        );
        let failed = |_: &CommandOutputOptions| Ok(output(1));
        assert!(
            sign_artifact(&options, auth, &failed)
                .unwrap_err()
                .contains("remote signature state may be unknown")
        );
    }
    #[test]
    fn verifies_exact_keyless_arguments_and_reports_invalid_signature() {
        let dir = fixture();
        let calls = std::sync::Mutex::new(Vec::<String>::new());
        let runner = |options: &CommandOutputOptions| {
            *calls.lock().unwrap() = options.args.clone();
            Ok(output(1))
        };
        let options = VerifyArtifactSignatureOptions::Blob {
            repository_path: dir.path().into(),
            artifact_path: "artifact.tgz".into(),
            bundle_path: "bundle".into(),
            trust: ArtifactSignatureTrust::Keyless {
                certificate_identity: "https://ci.example/id".into(),
                oidc_issuer: "https://issuer.example".into(),
            },
            timeout_ms: None,
        };
        let result = verify_artifact_signature(&options, &runner).unwrap();
        assert!(!result.signature_verified);
        assert_eq!(
            calls.lock().unwrap()[3..6]
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            vec![
                "--certificate-identity",
                "https://ci.example/id",
                "--certificate-oidc-issuer"
            ]
        );
        let bad = VerifyArtifactSignatureOptions::Container {
            repository_path: dir.path().into(),
            image_reference: "registry/app@sha256:aaaa".into(),
            trust: ArtifactSignatureTrust::Keyless {
                certificate_identity: "".into(),
                oidc_issuer: "issuer".into(),
            },
            timeout_ms: None,
        };
        assert!(
            verify_artifact_signature(&bad, &runner)
                .unwrap_err()
                .contains("identity is required")
        );
    }
    #[test]
    fn rejects_existing_bundle_before_authorization() {
        let dir = fixture();
        let called = Arc::new(AtomicBool::new(false));
        let callback_called = Arc::clone(&called);
        let auth: Arc<dyn ArtifactSigningAuthorizer> =
            Arc::new(move |_: &ArtifactSigningAuthorizationRequest, _| {
                callback_called.store(true, Ordering::SeqCst);
                Ok(true)
            });
        let runner = |_: &CommandOutputOptions| Ok(output(0));
        let options = SignArtifactOptions::Blob {
            repository_path: dir.path().into(),
            artifact_path: "artifact.tgz".into(),
            bundle_path: "bundle".into(),
            timeout_ms: None,
        };
        assert!(
            sign_artifact(&options, auth, &runner)
                .unwrap_err()
                .contains("already exists")
        );
        assert!(!called.load(Ordering::SeqCst));
    }
    #[test]
    fn signs_and_verifies_a_digest_pinned_container_with_exact_keyless_trust() {
        let dir = fixture();
        let reference = format!("registry.example/app@sha256:{}", "c".repeat(64));
        let expected_reference = reference.clone();
        let auth: Arc<dyn ArtifactSigningAuthorizer> =
            Arc::new(move |request: &ArtifactSigningAuthorizationRequest, _| {
                assert_eq!(
                    request,
                    &ArtifactSigningAuthorizationRequest::Container {
                        image_reference: expected_reference.clone(),
                        digest: "c".repeat(64)
                    }
                );
                Ok(true)
            });
        let runner = |_: &CommandOutputOptions| Ok(output(0));
        let signed = sign_artifact(
            &SignArtifactOptions::Container {
                repository_path: dir.path().into(),
                image_reference: reference.clone(),
                timeout_ms: None,
            },
            auth,
            &runner,
        )
        .unwrap();
        assert_eq!(signed.artifact_sha256, "c".repeat(64));
        let verified = verify_artifact_signature(
            &VerifyArtifactSignatureOptions::Container {
                repository_path: dir.path().into(),
                image_reference: reference,
                trust: ArtifactSignatureTrust::Keyless {
                    certificate_identity: "https://ci.example/id".into(),
                    oidc_issuer: "https://issuer.example".into(),
                },
                timeout_ms: None,
            },
            &runner,
        )
        .unwrap();
        assert!(verified.signature_verified);
    }
    #[test]
    fn public_key_verification_is_repository_confined_and_artifact_mutation_discards_evidence() {
        let dir = fixture();
        let runner = |options: &CommandOutputOptions| {
            assert!(options.args.contains(&"--key".to_owned()));
            assert!(
                options
                    .args
                    .contains(&dir.path().join("key.pub").to_string_lossy().into_owned())
            );
            Ok(output(1))
        };
        let options = VerifyArtifactSignatureOptions::Blob {
            repository_path: dir.path().into(),
            artifact_path: "artifact.tgz".into(),
            bundle_path: "bundle".into(),
            trust: ArtifactSignatureTrust::PublicKey {
                public_key_path: "key.pub".into(),
            },
            timeout_ms: None,
        };
        assert!(
            !verify_artifact_signature(&options, &runner)
                .unwrap()
                .signature_verified
        );
        let outside = tempfile::NamedTempFile::new().unwrap();
        let escape = VerifyArtifactSignatureOptions::Blob {
            repository_path: dir.path().into(),
            artifact_path: "artifact.tgz".into(),
            bundle_path: "bundle".into(),
            trust: ArtifactSignatureTrust::PublicKey {
                public_key_path: outside.path().to_string_lossy().into_owned(),
            },
            timeout_ms: None,
        };
        assert!(
            verify_artifact_signature(&escape, &runner)
                .unwrap_err()
                .contains("resolve inside the repository")
        );
        let mutate = |_: &CommandOutputOptions| {
            fs::write(dir.path().join("artifact.tgz"), b"changed").unwrap();
            Ok(output(0))
        };
        assert!(
            verify_artifact_signature(&options, &mutate)
                .unwrap_err()
                .contains("changed during verification")
        );
    }
    #[test]
    fn blocked_authorizer_times_out_without_running_cosign_or_retrying() {
        let dir = fixture();
        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let release = Arc::new((std::sync::Mutex::new(false), std::sync::Condvar::new()));
        let callback_gate = Arc::clone(&release);
        let authorizer: Arc<dyn ArtifactSigningAuthorizer> =
            Arc::new(move |_: &ArtifactSigningAuthorizationRequest, _| {
                started_tx.send(()).unwrap();
                let (lock, condition) = &*callback_gate;
                let mut released = lock.lock().unwrap();
                while !*released {
                    released = condition.wait(released).unwrap();
                }
                drop(released);
                finished_tx.send(()).unwrap();
                Ok(true)
            });
        let invoked = Arc::new(AtomicBool::new(false));
        let runner_called = Arc::clone(&invoked);
        let runner = move |_: &CommandOutputOptions| {
            runner_called.store(true, Ordering::SeqCst);
            Ok(output(0))
        };
        let options = SignArtifactOptions::Container {
            repository_path: dir.path().into(),
            image_reference: format!("registry/app@sha256:{}", "d".repeat(64)),
            timeout_ms: None,
        };
        let result = sign_artifact_with_authorization_timeout(
            &options,
            authorizer,
            &runner,
            Duration::from_millis(25),
        );
        assert!(result.unwrap_err().contains("timed out"));
        started_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(!invoked.load(Ordering::SeqCst));
        let (lock, condition) = &*release;
        *lock.lock().unwrap() = true;
        condition.notify_one();
        finished_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(!invoked.load(Ordering::SeqCst));
    }
    #[test]
    fn verification_failure_retains_bounded_sanitized_diagnostic_tail() {
        let dir = fixture();
        let mut tail = (0..34).map(|i| format!("line-{i}")).collect::<Vec<_>>();
        tail.push("Authorization: Bearer sensitive-token".into());
        tail.push(format!("diagnostic {}", "y".repeat(600)));
        tail.push("token=credential-value".into());
        let runner = |_: &CommandOutputOptions| {
            Ok(CommandOutput {
                exit_code: 1,
                output_file: "/tmp/cosign-failure.log".into(),
                line_count: 37,
                tail: tail.clone(),
                timed_out: false,
                launch_error_code: None,
            })
        };
        let options = VerifyArtifactSignatureOptions::Blob {
            repository_path: dir.path().into(),
            artifact_path: "artifact.tgz".into(),
            bundle_path: "bundle".into(),
            trust: ArtifactSignatureTrust::Keyless {
                certificate_identity: "https://ci.example/id".into(),
                oidc_issuer: "https://issuer.example".into(),
            },
            timeout_ms: None,
        };
        let result = verify_artifact_signature(&options, &runner).unwrap();
        assert!(!result.signature_verified);
        assert_eq!(result.diagnostics[0], "line-7");
        assert_eq!(result.diagnostics.len(), 30);
        assert_eq!(
            result.diagnostics[result.diagnostics.len() - 3],
            "Authorization=[REDACTED]"
        );
        assert_eq!(
            result.diagnostics[result.diagnostics.len() - 2]
                .chars()
                .count(),
            500
        );
        assert_eq!(result.diagnostics.last().unwrap(), "token=[REDACTED]");
        assert_eq!(result.line_count, Some(37));
        assert_eq!(
            result.output_file,
            Some(PathBuf::from("/tmp/cosign-failure.log"))
        );
    }
}
