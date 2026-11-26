//! Digest-bound release manifests and fail-closed, callback-driven promotion.

use crate::git_repository::check_git_repository;
use crate::source_snapshot::working_tree_fingerprint;
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use url::Url;

const DEFAULT_PROMOTION_TIMEOUT_MS: u64 = 300_000;
const MAX_PROMOTION_TIMEOUT_MS: u64 = 300_000;
const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
const MAX_TEXT_LENGTH: usize = 2048;
const AUTHORIZATION_TIMEOUT_MS: u64 = 30_000;
const SIGNATURE_VERIFICATION_TIMEOUT_MS: u64 = 300_000;
const MAX_RELEASE_CALLBACK_WORKERS: usize = 16;
static ACTIVE_RELEASE_CALLBACK_WORKERS: AtomicUsize = AtomicUsize::new(0);
fn deserialize_non_null_optional<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseCheckEvidence {
    pub name: String,
    pub kind: ReleaseCheckKind,
    pub passed: bool,
    pub source_fingerprint: String,
    pub evidence_sha256: String,
    #[serde(
        default,
        deserialize_with = "deserialize_non_null_optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub artifact_sha256: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReleaseCheckKind {
    Build,
    Test,
    Security,
    Acceptance,
    Provenance,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseSbomEvidence {
    pub passed: bool,
    pub outcome: String,
    pub scope: String,
    pub format: String,
    pub source_fingerprint: String,
    pub input_sha256: String,
    pub sbom_path: String,
    pub sbom_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReleaseSignaturePolicy {
    PublicKey {
        public_key_path: String,
    },
    Keyless {
        certificate_identity: String,
        oidc_issuer: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum ReleaseSignatureTrust {
    PublicKey {
        #[serde(rename = "publicKeyPath")]
        public_key_path: String,
        #[serde(rename = "publicKeySha256")]
        public_key_sha256: String,
    },
    Keyless {
        #[serde(rename = "certificateIdentity")]
        certificate_identity: String,
        #[serde(rename = "oidcIssuer")]
        oidc_issuer: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseManifestInput {
    pub repository_path: PathBuf,
    pub source_uri: String,
    pub source_fingerprint: String,
    pub artifact_path: String,
    pub checks: Vec<ReleaseCheckEvidence>,
    pub sbom: ReleaseSbomEvidence,
    pub signature_bundle_path: String,
    pub signature_trust: ReleaseSignaturePolicy,
    pub destination_url: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifestSource {
    pub uri: String,
    pub commit: String,
    pub fingerprint: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReleaseManifestArtifact {
    pub path: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifestSbom {
    pub path: String,
    pub sha256: String,
    pub input_sha256: String,
    pub format: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifestSignature {
    pub bundle_path: String,
    pub bundle_sha256: String,
    pub artifact_sha256: String,
    pub trust: ReleaseSignatureTrust,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseApproval {
    pub approval_id: String,
    pub approved_by: String,
    pub approved_at: String,
    pub candidate_manifest_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseManifest {
    pub version: u8,
    pub source: ReleaseManifestSource,
    pub artifact: ReleaseManifestArtifact,
    pub checks: Vec<ReleaseCheckEvidence>,
    pub sbom: ReleaseManifestSbom,
    pub signature: ReleaseManifestSignature,
    pub destination_url: String,
    #[serde(
        default,
        deserialize_with = "deserialize_non_null_optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub approval: Option<ReleaseApproval>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseManifestResult {
    pub manifest: ReleaseManifest,
    pub manifest_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseSignatureVerificationRequest {
    pub repository_path: PathBuf,
    pub artifact_path: String,
    pub bundle_path: String,
    pub trust: ReleaseSignaturePolicy,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseSignatureVerification {
    pub signature_verified: bool,
    pub artifact_sha256: String,
}

/// Runs on a capped detached worker. The caller waits at most 300 seconds;
/// a timed-out callback may continue and hold a worker slot until it exits.
pub trait ReleaseSignatureVerifier: Clone + Send + Sync + 'static {
    fn verify(
        &self,
        request: &ReleaseSignatureVerificationRequest,
    ) -> Result<ReleaseSignatureVerification, String>;
}

impl<F> ReleaseSignatureVerifier for F
where
    F: Fn(&ReleaseSignatureVerificationRequest) -> Result<ReleaseSignatureVerification, String>
        + Clone
        + Send
        + Sync
        + 'static,
{
    fn verify(
        &self,
        request: &ReleaseSignatureVerificationRequest,
    ) -> Result<ReleaseSignatureVerification, String> {
        self(request)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleaseApprovalRequest {
    pub candidate_manifest_sha256: String,
    pub source_commit: String,
    pub artifact_path: String,
    pub artifact_sha256: String,
    pub destination_url: String,
    pub manifest: ReleaseManifest,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReleaseApprovalDecision {
    Approved {
        approval_id: String,
        approved_by: String,
        approved_at: String,
    },
    Denied,
}

/// Host-owned approval callback. It runs on a bounded worker; after timeout it may continue.
pub trait ReleaseApprovalAuthorizer: Clone + Send + Sync + 'static {
    fn authorize(
        &self,
        request: &ReleaseApprovalRequest,
    ) -> Result<ReleaseApprovalDecision, String>;
}

impl<F> ReleaseApprovalAuthorizer for F
where
    F: Fn(&ReleaseApprovalRequest) -> Result<ReleaseApprovalDecision, String>
        + Clone
        + Send
        + Sync
        + 'static,
{
    fn authorize(
        &self,
        request: &ReleaseApprovalRequest,
    ) -> Result<ReleaseApprovalDecision, String> {
        self(request)
    }
}

enum CallbackOutcome<T> {
    Completed(T),
    Panicked,
    TimedOut,
    CapacityExhausted,
    CouldNotStart,
}

struct ReleaseCallbackWorker;

impl Drop for ReleaseCallbackWorker {
    fn drop(&mut self) {
        ACTIVE_RELEASE_CALLBACK_WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}

fn reserve_release_callback_worker() -> Option<ReleaseCallbackWorker> {
    ACTIVE_RELEASE_CALLBACK_WORKERS
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
            (active < MAX_RELEASE_CALLBACK_WORKERS).then_some(active + 1)
        })
        .ok()
        .map(|_| ReleaseCallbackWorker)
}

fn run_bounded_callback<T, F>(timeout: Duration, callback: F) -> CallbackOutcome<T>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let Some(worker_permit) = reserve_release_callback_worker() else {
        return CallbackOutcome::CapacityExhausted;
    };
    let (sender, receiver) = mpsc::sync_channel(1);
    let worker = thread::Builder::new()
        .name("release-operation".into())
        .spawn(move || {
            let _worker_permit = worker_permit;
            let result = catch_unwind(AssertUnwindSafe(callback)).ok();
            let _ = sender.send(result);
        });
    if worker.is_err() {
        return CallbackOutcome::CouldNotStart;
    }
    drop(worker);
    match receiver.recv_timeout(timeout) {
        Ok(Some(result)) => CallbackOutcome::Completed(result),
        Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => CallbackOutcome::Panicked,
        Err(mpsc::RecvTimeoutError::Timeout) => CallbackOutcome::TimedOut,
    }
}

fn run_signature_verifier<V: ReleaseSignatureVerifier>(
    verifier: &V,
    request: ReleaseSignatureVerificationRequest,
    timeout: Duration,
) -> Result<ReleaseSignatureVerification, String> {
    let verifier = verifier.clone();
    match run_bounded_callback(timeout, move || verifier.verify(&request)) {
        CallbackOutcome::Completed(Ok(result)) => Ok(result),
        CallbackOutcome::Completed(Err(_))
        | CallbackOutcome::Panicked
        | CallbackOutcome::TimedOut
        | CallbackOutcome::CapacityExhausted
        | CallbackOutcome::CouldNotStart => {
            Err("Release signature verification failed or timed out".into())
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleasePromotionRequest {
    pub artifact_path: PathBuf,
    pub artifact_sha256: String,
    pub destination_url: String,
    pub manifest: ReleaseManifest,
    pub manifest_sha256: String,
    pub timeout_ms: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReleasePromotionAcknowledgement {
    Succeeded {
        artifact_sha256: String,
        external_reference: Option<String>,
    },
    Failed {
        external_reference: Option<String>,
    },
}

/// Host-owned publisher callback. It runs on a bounded worker; after timeout it may continue.
pub trait ReleasePromoter: Clone + Send + Sync + 'static {
    fn promote(
        &self,
        request: &ReleasePromotionRequest,
    ) -> Result<ReleasePromotionAcknowledgement, String>;
}

impl<F> ReleasePromoter for F
where
    F: Fn(&ReleasePromotionRequest) -> Result<ReleasePromotionAcknowledgement, String>
        + Clone
        + Send
        + Sync
        + 'static,
{
    fn promote(
        &self,
        request: &ReleasePromotionRequest,
    ) -> Result<ReleasePromotionAcknowledgement, String> {
        self(request)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleasePromotionOptions {
    pub timeout_ms: Option<u64>,
}

impl Default for ReleasePromotionOptions {
    fn default() -> Self {
        Self { timeout_ms: None }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReleasePromotionResult {
    pub manifest: ReleaseManifest,
    pub manifest_sha256: String,
    pub outcome: ReleasePromotionOutcome,
    pub artifact_sha256: String,
    pub external_reference: Option<String>,
    pub summary: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReleasePromotionOutcome {
    Succeeded,
    Denied,
    Failed,
    Unknown,
}

struct ContainedFile {
    absolute_path: PathBuf,
    relative_path: String,
}

fn is_nonempty(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= MAX_TEXT_LENGTH
}

fn is_signature_text(value: &str) -> bool {
    is_nonempty(value)
        && !value
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_commit(value: &str) -> bool {
    matches!(value.len(), 40 | 64)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn canonical_uri(value: &str, label: &str, schemes: &[&str]) -> Result<String, String> {
    if value.trim().is_empty()
        || value
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
    {
        return Err(format!("{label} is required"));
    }
    let parsed = Url::parse(value).map_err(|_| format!("{label} must be an absolute URI"))?;
    if !schemes.contains(&parsed.scheme())
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(format!(
            "{label} must use a supported scheme and contain no credentials, query, or fragment"
        ));
    }
    let serialized = parsed.as_str();
    Ok(serialized
        .strip_suffix('/')
        .unwrap_or(serialized)
        .to_owned())
}

fn within(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok()
}

fn contained_file(root: &Path, selected_path: &str, label: &str) -> Result<ContainedFile, String> {
    let relative = Path::new(selected_path);
    if !is_nonempty(selected_path)
        || relative.is_absolute()
        || selected_path.contains('\\')
        || selected_path.contains('\0')
        || relative.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{label} path must be repository-relative and stay inside the repository"
        ));
    }
    let candidate = root.join(relative);
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("{label} must be a regular file inside the repository"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(format!(
            "{label} must be a regular file inside the repository"
        ));
    }
    let absolute_path = candidate
        .canonicalize()
        .map_err(|_| format!("{label} must resolve inside the repository"))?;
    if !within(root, &absolute_path) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    let relative_path = absolute_path
        .strip_prefix(root)
        .map_err(|_| format!("{label} must resolve inside the repository"))?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(ContainedFile {
        absolute_path,
        relative_path,
    })
}

fn same_file_version(left: &Metadata, right: &Metadata) -> bool {
    let mut same = left.is_file()
        && right.is_file()
        && left.len() == right.len()
        && left.modified().ok() == right.modified().ok();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        same = same
            && left.dev() == right.dev()
            && left.ino() == right.ino()
            && left.mtime() == right.mtime()
            && left.mtime_nsec() == right.mtime_nsec()
            && left.ctime() == right.ctime()
            && left.ctime_nsec() == right.ctime_nsec();
    }
    same
}

fn stable_sha256(path: &Path) -> Result<String, String> {
    let before = fs::symlink_metadata(path)
        .map_err(|_| "Release evidence must be a readable regular file".to_owned())?;
    if !before.is_file() || before.file_type().is_symlink() {
        return Err("Release evidence must be a regular file".into());
    }
    let mut file = File::open(path)
        .map_err(|_| "Release evidence must be a readable regular file".to_owned())?;
    let opened = file
        .metadata()
        .map_err(|_| "Release evidence must be a readable regular file".to_owned())?;
    if !same_file_version(&before, &opened) {
        return Err("Release evidence changed while its digest was calculated".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| "Release evidence must be a readable regular file".to_owned())?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    let after = fs::symlink_metadata(path)
        .map_err(|_| "Release evidence changed while its digest was calculated".to_owned())?;
    if !same_file_version(&before, &after) || !same_file_version(&opened, &after) {
        return Err("Release evidence changed while its digest was calculated".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn repository_root(repository_path: &Path) -> Result<PathBuf, String> {
    if repository_path.as_os_str().is_empty() || repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    let root = repository_path
        .canonicalize()
        .map_err(|_| "Release repository must be a clean Git repository".to_owned())?;
    check_git_repository(&root, true)
        .map_err(|_| "Release repository must be a clean Git repository".to_owned())?;
    Ok(root)
}

fn commit_from_fingerprint(fingerprint: &str) -> Result<String, String> {
    let (commit, tree) = fingerprint
        .split_once(':')
        .ok_or_else(|| "Repository source fingerprint is invalid".to_owned())?;
    if !valid_commit(commit) || !valid_commit(tree) {
        return Err("Repository source fingerprint is invalid".into());
    }
    Ok(commit.to_owned())
}

fn validate_checks(
    checks: &[ReleaseCheckEvidence],
    source_fingerprint: &str,
    artifact_sha256: &str,
) -> Result<(), String> {
    if checks.is_empty() || checks.len() > 64 {
        return Err("Release requires between 1 and 64 successful check records".into());
    }
    let mut names = HashSet::with_capacity(checks.len());
    for check in checks {
        if !is_nonempty(&check.name)
            || !is_nonempty(&check.source_fingerprint)
            || !valid_sha256(&check.evidence_sha256)
            || check
                .artifact_sha256
                .as_deref()
                .is_some_and(|digest| !valid_sha256(digest))
        {
            return Err("Release check evidence is invalid".into());
        }
        if !check.passed {
            return Err("Release requires successful check records".into());
        }
        if !names.insert(check.name.as_str()) {
            return Err("Release check names must be unique".into());
        }
        if check.source_fingerprint != source_fingerprint {
            return Err("Every release check must use the exact release source fingerprint".into());
        }
    }
    for required_kind in [ReleaseCheckKind::Build, ReleaseCheckKind::Provenance] {
        if !checks.iter().any(|check| {
            check.kind == required_kind && check.artifact_sha256.as_deref() == Some(artifact_sha256)
        }) {
            return Err(format!(
                "Release requires {} evidence bound to the exact promoted artifact",
                match required_kind {
                    ReleaseCheckKind::Build => "build",
                    ReleaseCheckKind::Provenance => "provenance",
                    _ => unreachable!(),
                }
            ));
        }
    }
    if !checks.iter().any(|check| {
        check.kind == ReleaseCheckKind::Acceptance
            && check.artifact_sha256.as_deref() == Some(artifact_sha256)
    }) {
        return Err(
            "A passing acceptance check bound to the exact promoted artifact is required".into(),
        );
    }
    Ok(())
}

fn validate_trust(trust: &ReleaseSignatureTrust) -> Result<(), String> {
    match trust {
        ReleaseSignatureTrust::PublicKey {
            public_key_path,
            public_key_sha256,
        } => {
            if !is_signature_text(public_key_path) || !valid_sha256(public_key_sha256) {
                return Err("Release signature trust policy is invalid".into());
            }
        }
        ReleaseSignatureTrust::Keyless {
            certificate_identity,
            oidc_issuer,
        } => {
            if !is_signature_text(certificate_identity) || !is_signature_text(oidc_issuer) {
                return Err("Release signature trust policy is invalid".into());
            }
        }
    }
    Ok(())
}

fn validate_policy(policy: &ReleaseSignaturePolicy) -> Result<(), String> {
    match policy {
        ReleaseSignaturePolicy::PublicKey { public_key_path }
            if !is_signature_text(public_key_path) =>
        {
            Err("Release signature trust policy is invalid".into())
        }
        ReleaseSignaturePolicy::Keyless {
            certificate_identity,
            oidc_issuer,
        } if !is_signature_text(certificate_identity) || !is_signature_text(oidc_issuer) => {
            Err("Release signature trust policy is invalid".into())
        }
        _ => Ok(()),
    }
}

fn policy_from_trust(trust: &ReleaseSignatureTrust) -> ReleaseSignaturePolicy {
    match trust {
        ReleaseSignatureTrust::PublicKey {
            public_key_path, ..
        } => ReleaseSignaturePolicy::PublicKey {
            public_key_path: public_key_path.clone(),
        },
        ReleaseSignatureTrust::Keyless {
            certificate_identity,
            oidc_issuer,
        } => ReleaseSignaturePolicy::Keyless {
            certificate_identity: certificate_identity.clone(),
            oidc_issuer: oidc_issuer.clone(),
        },
    }
}

fn validate_release_manifest_inner(manifest: &ReleaseManifest) -> Result<(), String> {
    if manifest.version != 1
        || !is_nonempty(&manifest.source.uri)
        || !valid_commit(&manifest.source.commit)
        || !is_nonempty(&manifest.source.fingerprint)
        || !is_nonempty(&manifest.artifact.path)
        || !valid_sha256(&manifest.artifact.sha256)
        || !is_nonempty(&manifest.sbom.path)
        || !valid_sha256(&manifest.sbom.sha256)
        || !valid_sha256(&manifest.sbom.input_sha256)
        || !matches!(
            manifest.sbom.format.as_str(),
            "cyclonedx-json" | "spdx-json"
        )
        || !is_nonempty(&manifest.signature.bundle_path)
        || !valid_sha256(&manifest.signature.bundle_sha256)
        || !valid_sha256(&manifest.signature.artifact_sha256)
        || !is_nonempty(&manifest.destination_url)
        || manifest.checks.is_empty()
        || manifest.checks.len() > 64
    {
        return Err("Release manifest is invalid".into());
    }
    validate_trust(&manifest.signature.trust)?;
    let source_uri = canonical_uri(&manifest.source.uri, "Source URI", &["https", "ssh"])?;
    let destination = canonical_uri(&manifest.destination_url, "Release destination", &["https"])?;
    if source_uri != manifest.source.uri || destination != manifest.destination_url {
        return Err("Release source or destination URI is not canonical".into());
    }
    if manifest.signature.artifact_sha256 != manifest.artifact.sha256 {
        return Err("Release signature evidence does not bind the artifact digest".into());
    }
    if manifest.sbom.input_sha256 != manifest.artifact.sha256 {
        return Err("Release SBOM does not describe the promoted artifact".into());
    }
    validate_checks(
        &manifest.checks,
        &manifest.source.fingerprint,
        &manifest.artifact.sha256,
    )?;
    if let Some(approval) = &manifest.approval {
        if !is_nonempty(&approval.approval_id)
            || !is_nonempty(&approval.approved_by)
            || !is_nonempty(&approval.approved_at)
            || !valid_sha256(&approval.candidate_manifest_sha256)
        {
            return Err("Release approval evidence is invalid".into());
        }
    }
    Ok(())
}

/// Validates an untrusted JSON value using the strict release-manifest shape.
pub fn parse_release_manifest(value: Value) -> Result<ReleaseManifest, String> {
    let manifest: ReleaseManifest =
        serde_json::from_value(value).map_err(|_| "Release manifest is invalid".to_owned())?;
    validate_release_manifest_inner(&manifest)?;
    Ok(manifest)
}

/// Validates all manifest values, including digest bindings and required check kinds.
pub fn validate_release_manifest(manifest: &ReleaseManifest) -> Result<(), String> {
    validate_release_manifest_inner(manifest)
}

fn manifest_digest(manifest: &ReleaseManifest) -> Result<String, String> {
    let value = serde_json::to_value(manifest)
        .map_err(|_| "Release manifest could not be serialized".to_owned())?;
    let serialized = serde_json::to_string(&value)
        .map_err(|_| "Release manifest could not be serialized".to_owned())?;
    if serialized.len() > MAX_MANIFEST_BYTES {
        return Err("Release manifest exceeds the 1 MiB size limit".into());
    }
    Ok(format!("{:x}", Sha256::digest(serialized.as_bytes())))
}

fn validate_sbom(
    sbom: &ReleaseSbomEvidence,
    source_fingerprint: &str,
    artifact_sha256: &str,
) -> Result<(), String> {
    if !sbom.passed
        || sbom.outcome != "succeeded"
        || sbom.scope != "deployed-artifact"
        || sbom.source_fingerprint != source_fingerprint
        || sbom.input_sha256 != artifact_sha256
        || !valid_sha256(&sbom.sbom_sha256)
        || !matches!(sbom.format.as_str(), "cyclonedx-json" | "spdx-json")
    {
        return Err("Release requires a successful deployed-artifact SBOM for the exact source and artifact digest".into());
    }
    Ok(())
}

fn verify_signature<V: ReleaseSignatureVerifier>(
    root: &Path,
    manifest: &ReleaseManifest,
    verifier: &V,
) -> Result<(), String> {
    let artifact = contained_file(root, &manifest.artifact.path, "Release artifact")?;
    let bundle = contained_file(root, &manifest.signature.bundle_path, "Signature bundle")?;
    if stable_sha256(&artifact.absolute_path)? != manifest.artifact.sha256
        || stable_sha256(&bundle.absolute_path)? != manifest.signature.bundle_sha256
    {
        return Err("Release artifact or signature bundle changed after manifest creation".into());
    }
    if let ReleaseSignatureTrust::PublicKey {
        public_key_path,
        public_key_sha256,
    } = &manifest.signature.trust
    {
        let key = contained_file(root, public_key_path, "Signature public key")?;
        if stable_sha256(&key.absolute_path)? != *public_key_sha256 {
            return Err("Release signature public key changed after manifest creation".into());
        }
    }
    let request = ReleaseSignatureVerificationRequest {
        repository_path: root.to_path_buf(),
        artifact_path: artifact.relative_path,
        bundle_path: bundle.relative_path,
        trust: policy_from_trust(&manifest.signature.trust),
    };
    let result = run_signature_verifier(
        verifier,
        request,
        Duration::from_millis(SIGNATURE_VERIFICATION_TIMEOUT_MS),
    )
    .map_err(|_| {
        "Release artifact signature verification failed against the recorded trust policy"
            .to_owned()
    })?;
    if !result.signature_verified || result.artifact_sha256 != manifest.artifact.sha256 {
        return Err(
            "Release artifact signature verification failed against the recorded trust policy"
                .into(),
        );
    }
    if stable_sha256(&artifact.absolute_path)? != manifest.artifact.sha256
        || stable_sha256(&bundle.absolute_path)? != manifest.signature.bundle_sha256
    {
        return Err("Release artifact or signature bundle changed during verification".into());
    }
    if let ReleaseSignatureTrust::PublicKey {
        public_key_path,
        public_key_sha256,
    } = &manifest.signature.trust
    {
        let key = contained_file(root, public_key_path, "Signature public key")?;
        if stable_sha256(&key.absolute_path)? != *public_key_sha256 {
            return Err("Release signature public key changed during verification".into());
        }
    }
    Ok(())
}

fn validate_fresh_manifest<V: ReleaseSignatureVerifier>(
    root: &Path,
    manifest: &ReleaseManifest,
    verifier: &V,
) -> Result<(), String> {
    validate_release_manifest_inner(manifest)?;
    let fingerprint = working_tree_fingerprint(root)?;
    if fingerprint != manifest.source.fingerprint
        || commit_from_fingerprint(&fingerprint)? != manifest.source.commit
    {
        return Err("Release source changed after manifest creation".into());
    }
    let artifact = contained_file(root, &manifest.artifact.path, "Release artifact")?;
    let sbom = contained_file(root, &manifest.sbom.path, "Release SBOM")?;
    if stable_sha256(&artifact.absolute_path)? != manifest.artifact.sha256 {
        return Err("Release artifact digest changed after manifest creation".into());
    }
    validate_checks(
        &manifest.checks,
        &manifest.source.fingerprint,
        &manifest.artifact.sha256,
    )?;
    if stable_sha256(&sbom.absolute_path)? != manifest.sbom.sha256 {
        return Err("Release SBOM changed after manifest creation".into());
    }
    if manifest.sbom.input_sha256 != manifest.artifact.sha256 {
        return Err("Release SBOM does not describe the promoted artifact".into());
    }
    verify_signature(root, manifest, verifier)?;
    let after = working_tree_fingerprint(root)?;
    if after != manifest.source.fingerprint
        || commit_from_fingerprint(&after)? != manifest.source.commit
    {
        return Err("Release source changed during manifest verification".into());
    }
    Ok(())
}

/// Binds clean source, passing checks, deployed-artifact SBOM, and a verified signature to one digest.
pub fn create_release_manifest<V: ReleaseSignatureVerifier>(
    options: &ReleaseManifestInput,
    verifier: &V,
) -> Result<ReleaseManifestResult, String> {
    let root = repository_root(&options.repository_path)?;
    let source_uri = canonical_uri(&options.source_uri, "Source URI", &["https", "ssh"])?;
    let destination_url =
        canonical_uri(&options.destination_url, "Release destination", &["https"])?;
    validate_policy(&options.signature_trust)?;
    let fingerprint = working_tree_fingerprint(&root)?;
    if fingerprint != options.source_fingerprint {
        return Err("Release source does not match the checks' recorded fingerprint".into());
    }
    let commit = commit_from_fingerprint(&fingerprint)?;
    let artifact = contained_file(&root, &options.artifact_path, "Release artifact")?;
    let artifact_sha256 = stable_sha256(&artifact.absolute_path)?;
    validate_checks(&options.checks, &fingerprint, &artifact_sha256)?;
    validate_sbom(&options.sbom, &fingerprint, &artifact_sha256)?;
    let sbom_file = contained_file(&root, &options.sbom.sbom_path, "Release SBOM")?;
    let sbom_sha256 = stable_sha256(&sbom_file.absolute_path)?;
    if sbom_sha256 != options.sbom.sbom_sha256 {
        return Err("Release SBOM digest does not match its successful generation evidence".into());
    }
    let bundle = contained_file(&root, &options.signature_bundle_path, "Signature bundle")?;
    let bundle_sha256 = stable_sha256(&bundle.absolute_path)?;
    let (trust, policy) = match &options.signature_trust {
        ReleaseSignaturePolicy::PublicKey { public_key_path } => {
            let key = contained_file(&root, public_key_path, "Signature public key")?;
            let key_sha256 = stable_sha256(&key.absolute_path)?;
            (
                ReleaseSignatureTrust::PublicKey {
                    public_key_path: key.relative_path,
                    public_key_sha256: key_sha256,
                },
                options.signature_trust.clone(),
            )
        }
        ReleaseSignaturePolicy::Keyless {
            certificate_identity,
            oidc_issuer,
        } => (
            ReleaseSignatureTrust::Keyless {
                certificate_identity: certificate_identity.clone(),
                oidc_issuer: oidc_issuer.clone(),
            },
            options.signature_trust.clone(),
        ),
    };
    let verification_request = ReleaseSignatureVerificationRequest {
        repository_path: root.clone(),
        artifact_path: artifact.relative_path.clone(),
        bundle_path: bundle.relative_path.clone(),
        trust: policy,
    };
    let verification = run_signature_verifier(
        verifier,
        verification_request,
        Duration::from_millis(SIGNATURE_VERIFICATION_TIMEOUT_MS),
    )
    .map_err(|_| {
        "Release artifact signature was not verified for the exact artifact digest and recorded trust policy".to_owned()
    })?;
    if !verification.signature_verified || verification.artifact_sha256 != artifact_sha256 {
        return Err("Release artifact signature was not verified for the exact artifact digest and recorded trust policy".into());
    }
    if stable_sha256(&artifact.absolute_path)? != artifact_sha256
        || stable_sha256(&bundle.absolute_path)? != bundle_sha256
    {
        return Err("Release artifact signature was not verified for the exact artifact digest and recorded trust policy".into());
    }
    if let ReleaseSignatureTrust::PublicKey {
        public_key_path,
        public_key_sha256,
    } = &trust
    {
        let key = contained_file(&root, public_key_path, "Signature public key")?;
        if stable_sha256(&key.absolute_path)? != *public_key_sha256 {
            return Err("Release artifact signature was not verified for the exact artifact digest and recorded trust policy".into());
        }
    }
    let manifest = ReleaseManifest {
        version: 1,
        source: ReleaseManifestSource {
            uri: source_uri,
            commit,
            fingerprint: fingerprint.clone(),
        },
        artifact: ReleaseManifestArtifact {
            path: artifact.relative_path,
            sha256: artifact_sha256.clone(),
        },
        checks: options.checks.clone(),
        sbom: ReleaseManifestSbom {
            path: sbom_file.relative_path,
            sha256: sbom_sha256,
            input_sha256: options.sbom.input_sha256.clone(),
            format: options.sbom.format.clone(),
        },
        signature: ReleaseManifestSignature {
            bundle_path: bundle.relative_path,
            bundle_sha256,
            artifact_sha256,
            trust,
        },
        destination_url,
        approval: None,
    };
    validate_release_manifest_inner(&manifest)?;
    let after = working_tree_fingerprint(&root)?;
    if after != fingerprint || commit_from_fingerprint(&after)? != manifest.source.commit {
        return Err("Release source changed while creating the manifest".into());
    }
    let manifest_sha256 = manifest_digest(&manifest)?;
    Ok(ReleaseManifestResult {
        manifest,
        manifest_sha256,
    })
}

fn unknown_result(
    manifest: ReleaseManifest,
    manifest_sha256: String,
    summary: &str,
) -> ReleasePromotionResult {
    ReleasePromotionResult {
        artifact_sha256: manifest.artifact.sha256.clone(),
        manifest,
        manifest_sha256,
        outcome: ReleasePromotionOutcome::Unknown,
        external_reference: None,
        summary: summary.to_owned(),
    }
}

/// Requires fresh evidence, approval, and a matching digest acknowledgement; never retries.
///
/// Timed-out callbacks run on a bounded detached worker and may continue after this returns.
pub fn promote_release_manifest<V, A, P>(
    repository_path: &Path,
    candidate: &ReleaseManifest,
    authorize: &A,
    promote: &P,
    options: &ReleasePromotionOptions,
    verifier: &V,
) -> Result<ReleasePromotionResult, String>
where
    V: ReleaseSignatureVerifier,
    A: ReleaseApprovalAuthorizer,
    P: ReleasePromoter,
{
    promote_release_manifest_with_authorization_timeout(
        repository_path,
        candidate,
        authorize,
        promote,
        options,
        verifier,
        Duration::from_millis(AUTHORIZATION_TIMEOUT_MS),
    )
}

fn promote_release_manifest_with_authorization_timeout<V, A, P>(
    repository_path: &Path,
    candidate: &ReleaseManifest,
    authorize: &A,
    promote: &P,
    options: &ReleasePromotionOptions,
    verifier: &V,
    authorization_timeout: Duration,
) -> Result<ReleasePromotionResult, String>
where
    V: ReleaseSignatureVerifier,
    A: ReleaseApprovalAuthorizer,
    P: ReleasePromoter,
{
    let timeout_ms = options.timeout_ms.unwrap_or(DEFAULT_PROMOTION_TIMEOUT_MS);
    if !(1_000..=MAX_PROMOTION_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Release promotion timeout must be between 1000 and {MAX_PROMOTION_TIMEOUT_MS} milliseconds"
        ));
    }
    let root = repository_root(repository_path)?;
    validate_release_manifest_inner(candidate)?;
    let mut unsigned_candidate = candidate.clone();
    unsigned_candidate.approval = None;
    let base_digest = manifest_digest(&unsigned_candidate)?;
    validate_fresh_manifest(&root, &unsigned_candidate, verifier)?;
    let request = ReleaseApprovalRequest {
        candidate_manifest_sha256: base_digest.clone(),
        source_commit: unsigned_candidate.source.commit.clone(),
        artifact_path: unsigned_candidate.artifact.path.clone(),
        artifact_sha256: unsigned_candidate.artifact.sha256.clone(),
        destination_url: unsigned_candidate.destination_url.clone(),
        manifest: unsigned_candidate.clone(),
    };
    let authorizer = authorize.clone();
    let decision = match run_bounded_callback(authorization_timeout, move || {
        authorizer.authorize(&request)
    }) {
        CallbackOutcome::Completed(Ok(decision)) => decision,
        CallbackOutcome::Completed(Err(_))
        | CallbackOutcome::Panicked
        | CallbackOutcome::TimedOut
        | CallbackOutcome::CapacityExhausted
        | CallbackOutcome::CouldNotStart => {
            return Ok(unknown_result(
                unsigned_candidate,
                base_digest,
                "Release approval failed or timed out; no promotion was attempted",
            ));
        }
    };
    let (approval_id, approved_by, approved_at) = match decision {
        ReleaseApprovalDecision::Denied => {
            return Ok(ReleasePromotionResult {
                artifact_sha256: unsigned_candidate.artifact.sha256.clone(),
                manifest: unsigned_candidate,
                manifest_sha256: base_digest,
                outcome: ReleasePromotionOutcome::Denied,
                external_reference: None,
                summary: "Release promotion was not approved".into(),
            });
        }
        ReleaseApprovalDecision::Approved {
            approval_id,
            approved_by,
            approved_at,
        } => {
            if !is_nonempty(&approval_id)
                || !is_nonempty(&approved_by)
                || !is_nonempty(&approved_at)
                || DateTime::parse_from_rfc3339(&approved_at).is_err()
            {
                return Ok(unknown_result(
                    unsigned_candidate,
                    base_digest,
                    "Release approval returned an invalid decision; no promotion was attempted",
                ));
            }
            (approval_id, approved_by, approved_at)
        }
    };
    let mut manifest = unsigned_candidate;
    manifest.approval = Some(ReleaseApproval {
        approval_id,
        approved_by,
        approved_at,
        candidate_manifest_sha256: base_digest.clone(),
    });
    validate_release_manifest_inner(&manifest)?;
    let approved_manifest_sha256 = manifest_digest(&manifest)?;
    if validate_fresh_manifest(&root, &manifest, verifier).is_err() {
        return Ok(unknown_result(
            manifest,
            approved_manifest_sha256,
            "Release evidence changed after approval; no publisher call was made",
        ));
    }
    let artifact = contained_file(&root, &manifest.artifact.path, "Release artifact")?;
    let promotion_request = ReleasePromotionRequest {
        artifact_path: artifact.absolute_path.clone(),
        artifact_sha256: manifest.artifact.sha256.clone(),
        destination_url: manifest.destination_url.clone(),
        manifest: manifest.clone(),
        manifest_sha256: approved_manifest_sha256.clone(),
        timeout_ms,
    };
    let publisher = promote.clone();
    let acknowledgement = match run_bounded_callback(Duration::from_millis(timeout_ms), move || {
        publisher.promote(&promotion_request)
    }) {
        CallbackOutcome::Completed(Ok(acknowledgement)) => acknowledgement,
        CallbackOutcome::TimedOut => {
            return Ok(unknown_result(
                manifest,
                approved_manifest_sha256,
                "Release promotion timed out; inspect destination before retrying",
            ));
        }
        CallbackOutcome::Completed(Err(_)) | CallbackOutcome::Panicked => {
            return Ok(unknown_result(
                manifest,
                approved_manifest_sha256,
                "Release promotion failed without a definitive remote result; inspect destination before retrying",
            ));
        }
        CallbackOutcome::CapacityExhausted | CallbackOutcome::CouldNotStart => {
            return Ok(unknown_result(
                manifest,
                approved_manifest_sha256,
                "Release promotion could not start; inspect destination before retrying",
            ));
        }
    };
    let source_stable = working_tree_fingerprint(&root)
        .ok()
        .is_some_and(|fingerprint| {
            fingerprint == manifest.source.fingerprint
                && commit_from_fingerprint(&fingerprint).ok().as_deref()
                    == Some(manifest.source.commit.as_str())
        });
    let artifact_stable = stable_sha256(&artifact.absolute_path)
        .ok()
        .is_some_and(|digest| digest == manifest.artifact.sha256);
    let external_reference = match &acknowledgement {
        ReleasePromotionAcknowledgement::Succeeded {
            external_reference, ..
        }
        | ReleasePromotionAcknowledgement::Failed { external_reference } => {
            external_reference.clone()
        }
    };
    let valid_reference = external_reference.as_deref().is_none_or(is_nonempty);
    if !source_stable || !artifact_stable {
        return Ok(ReleasePromotionResult {
            artifact_sha256: manifest.artifact.sha256.clone(),
            manifest,
            manifest_sha256: approved_manifest_sha256,
            outcome: ReleasePromotionOutcome::Unknown,
            external_reference: if valid_reference {
                external_reference
            } else {
                None
            },
            summary:
                "Source or artifact changed during promotion; inspect destination before retrying"
                    .into(),
        });
    }
    if !valid_reference {
        return Ok(unknown_result(
            manifest,
            approved_manifest_sha256,
            "Promotion adapter returned an invalid acknowledgement; inspect destination before retrying",
        ));
    }
    match acknowledgement {
        ReleasePromotionAcknowledgement::Failed { external_reference } => {
            Ok(ReleasePromotionResult {
                artifact_sha256: manifest.artifact.sha256.clone(),
                manifest,
                manifest_sha256: approved_manifest_sha256,
                outcome: ReleasePromotionOutcome::Failed,
                external_reference,
                summary: "Promotion adapter reported a definitive failure".into(),
            })
        }
        ReleasePromotionAcknowledgement::Succeeded {
            artifact_sha256,
            external_reference,
        } => {
            if !valid_sha256(&artifact_sha256) {
                return Ok(unknown_result(
                    manifest,
                    approved_manifest_sha256,
                    "Promotion adapter returned an invalid acknowledgement; inspect destination before retrying",
                ));
            }
            if artifact_sha256 != manifest.artifact.sha256 {
                return Ok(ReleasePromotionResult {
                    artifact_sha256: manifest.artifact.sha256.clone(),
                    manifest,
                    manifest_sha256: approved_manifest_sha256,
                    outcome: ReleasePromotionOutcome::Unknown,
                    external_reference,
                    summary: "Destination did not acknowledge the exact UAT-tested artifact digest; inspect destination".into(),
                });
            }
            Ok(ReleasePromotionResult {
                artifact_sha256: manifest.artifact.sha256.clone(),
                manifest,
                manifest_sha256: approved_manifest_sha256,
                outcome: ReleasePromotionOutcome::Succeeded,
                external_reference,
                summary: "Promoted the exact artifact digest recorded in release evidence".into(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::TempDir;

    fn sha(value: &str) -> String {
        format!("{:x}", Sha256::digest(value.as_bytes()))
    }

    fn git(root: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .output()
            .expect("git should run for a temporary repository");
        assert!(output.status.success(), "git command failed");
        String::from_utf8(output.stdout)
            .expect("git output is UTF-8")
            .trim()
            .to_owned()
    }

    fn fixture() -> (TempDir, ReleaseManifestInput) {
        let directory = tempfile::tempdir().expect("temporary repository");
        let root = directory.path();
        fs::write(
            root.join(".gitignore"),
            "artifact.bin\nsbom.json\nsignature.bundle\npublic.pem\n",
        )
        .expect("gitignore");
        assert!(
            Command::new("git")
                .arg("init")
                .arg("-q")
                .arg(root)
                .status()
                .unwrap()
                .success()
        );
        git(root, &["add", ".gitignore"]);
        assert!(
            Command::new("git")
                .arg("-C")
                .arg(root)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.test",
                    "commit",
                    "-qm",
                    "initial"
                ])
                .status()
                .unwrap()
                .success()
        );
        let artifact = "tested artifact bytes";
        let sbom = "{\"bomFormat\":\"CycloneDX\"}\n";
        fs::write(root.join("artifact.bin"), artifact).unwrap();
        fs::write(root.join("sbom.json"), sbom).unwrap();
        fs::write(root.join("signature.bundle"), "signature bundle").unwrap();
        fs::write(root.join("public.pem"), "pinned key").unwrap();
        let fingerprint = working_tree_fingerprint(root).expect("source fingerprint");
        let checks = vec![
            ReleaseCheckEvidence {
                name: "build".into(),
                kind: ReleaseCheckKind::Build,
                passed: true,
                source_fingerprint: fingerprint.clone(),
                evidence_sha256: sha("build evidence"),
                artifact_sha256: Some(sha(artifact)),
            },
            ReleaseCheckEvidence {
                name: "provenance".into(),
                kind: ReleaseCheckKind::Provenance,
                passed: true,
                source_fingerprint: fingerprint.clone(),
                evidence_sha256: sha("attestation"),
                artifact_sha256: Some(sha(artifact)),
            },
            ReleaseCheckEvidence {
                name: "acceptance".into(),
                kind: ReleaseCheckKind::Acceptance,
                passed: true,
                source_fingerprint: fingerprint.clone(),
                evidence_sha256: sha("UAT"),
                artifact_sha256: Some(sha(artifact)),
            },
        ];
        let input = ReleaseManifestInput {
            repository_path: root.to_path_buf(),
            source_uri: "https://github.com/example/app.git".into(),
            source_fingerprint: fingerprint.clone(),
            artifact_path: "artifact.bin".into(),
            checks,
            sbom: ReleaseSbomEvidence {
                passed: true,
                outcome: "succeeded".into(),
                scope: "deployed-artifact".into(),
                format: "cyclonedx-json".into(),
                source_fingerprint: fingerprint,
                input_sha256: sha(artifact),
                sbom_path: "sbom.json".into(),
                sbom_sha256: sha(sbom),
            },
            signature_bundle_path: "signature.bundle".into(),
            signature_trust: ReleaseSignaturePolicy::Keyless {
                certificate_identity: "https://example.test/release".into(),
                oidc_issuer: "https://issuer.example.test".into(),
            },
            destination_url: "https://releases.example.test/app/v1".into(),
        };
        (directory, input)
    }

    fn verifier() -> impl ReleaseSignatureVerifier {
        |_request: &ReleaseSignatureVerificationRequest| -> Result<ReleaseSignatureVerification, String> {
            Ok(ReleaseSignatureVerification {
                signature_verified: true,
                artifact_sha256: sha("tested artifact bytes"),
            })
        }
    }

    #[test]
    fn release_creation_binds_artifact_checks_sbom_signature_and_destination() {
        let (_directory, input) = fixture();
        let result = create_release_manifest(&input, &verifier()).expect("manifest");
        let digest = sha("tested artifact bytes");
        assert_eq!(result.manifest.artifact.sha256, digest);
        assert_eq!(result.manifest.sbom.input_sha256, digest);
        assert_eq!(result.manifest.signature.artifact_sha256, digest);
        assert!(
            result
                .manifest
                .checks
                .iter()
                .all(|check| check.source_fingerprint == input.source_fingerprint)
        );
        assert!(valid_sha256(&result.manifest_sha256));
    }

    #[test]
    fn release_rejects_unbound_checks_sbom_signature_and_escaping_paths() {
        let (_directory, input) = fixture();
        let verifier = verifier();
        let mut bad = input.clone();
        bad.checks[2].artifact_sha256 = Some(sha("different bytes"));
        assert!(
            create_release_manifest(&bad, &verifier)
                .unwrap_err()
                .contains("exact promoted artifact")
        );
        let mut bad = input.clone();
        bad.sbom.input_sha256 = sha("different bytes");
        assert!(
            create_release_manifest(&bad, &verifier)
                .unwrap_err()
                .contains("exact source and artifact digest")
        );
        let mut bad = input.clone();
        bad.artifact_path = "../outside.bin".into();
        assert!(create_release_manifest(&bad, &verifier).is_err());
        let failed = |_request: &ReleaseSignatureVerificationRequest|
            -> Result<ReleaseSignatureVerification, String> {
            Ok(ReleaseSignatureVerification {
                signature_verified: false,
                artifact_sha256: sha("tested artifact bytes"),
            })
        };
        assert!(
            create_release_manifest(&input, &failed)
                .unwrap_err()
                .contains("signature was not verified")
        );
    }

    #[test]
    fn approval_and_promotion_are_ordered_and_digest_acknowledged() {
        let (_directory, input) = fixture();
        let result = create_release_manifest(&input, &verifier()).unwrap();
        let authorized_digest = result.manifest.artifact.sha256.clone();
        let approval_digest = authorized_digest.clone();
        let publisher_digest = authorized_digest.clone();
        let promoted = promote_release_manifest(
            &input.repository_path,
            &result.manifest,
            &move |request: &ReleaseApprovalRequest| {
                assert_eq!(request.artifact_sha256, approval_digest);
                Ok(ReleaseApprovalDecision::Approved {
                    approval_id: "approval-1".into(),
                    approved_by: "manager".into(),
                    approved_at: "2026-11-17T12:00:00.000Z".into(),
                })
            },
            &move |request: &ReleasePromotionRequest| {
                assert_eq!(request.artifact_sha256, publisher_digest);
                assert_eq!(
                    fs::read(&request.artifact_path).unwrap(),
                    b"tested artifact bytes"
                );
                Ok(ReleasePromotionAcknowledgement::Succeeded {
                    artifact_sha256: publisher_digest.clone(),
                    external_reference: Some("release:1".into()),
                })
            },
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(promoted.outcome, ReleasePromotionOutcome::Succeeded);
        assert_eq!(
            promoted.manifest.approval.unwrap().approval_id,
            "approval-1"
        );
        assert_eq!(promoted.external_reference.as_deref(), Some("release:1"));
    }

    #[test]
    fn denied_invalid_and_stale_approvals_never_publish() {
        let (_directory, input) = fixture();
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let publisher = |_request: &ReleasePromotionRequest| -> Result<ReleasePromotionAcknowledgement, String> {
            panic!("publisher must not be called")
        };
        let denied = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &|_: &ReleaseApprovalRequest| Ok(ReleaseApprovalDecision::Denied),
            &publisher,
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(denied.outcome, ReleasePromotionOutcome::Denied);
        let invalid = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &|_: &ReleaseApprovalRequest| {
                Ok(ReleaseApprovalDecision::Approved {
                    approval_id: " ".into(),
                    approved_by: "manager".into(),
                    approved_at: "2026-11-17T12:00:00Z".into(),
                })
            },
            &publisher,
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(invalid.outcome, ReleasePromotionOutcome::Unknown);
        let failed_approval = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &|_: &ReleaseApprovalRequest| Err("untrusted authorization details".into()),
            &publisher,
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(failed_approval.outcome, ReleasePromotionOutcome::Unknown);
    }

    #[test]
    fn evidence_mutation_after_approval_and_bad_remote_digest_fail_closed() {
        let (_directory, input) = fixture();
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let changed_artifact_path = input.repository_path.join("artifact.bin");
        let changed = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &move |_: &ReleaseApprovalRequest| {
                fs::write(&changed_artifact_path, "changed after approval").unwrap();
                Ok(ReleaseApprovalDecision::Approved {
                    approval_id: "approval-2".into(),
                    approved_by: "manager".into(),
                    approved_at: "2026-11-17T12:00:00Z".into(),
                })
            },
            &|_: &ReleasePromotionRequest| panic!("changed evidence must not be published"),
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(changed.outcome, ReleasePromotionOutcome::Unknown);

        let (_directory, input) = fixture();
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let mismatch = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &|_: &ReleaseApprovalRequest| {
                Ok(ReleaseApprovalDecision::Approved {
                    approval_id: "approval-3".into(),
                    approved_by: "manager".into(),
                    approved_at: "2026-11-17T12:00:00Z".into(),
                })
            },
            &|_: &ReleasePromotionRequest| {
                Ok(ReleasePromotionAcknowledgement::Succeeded {
                    artifact_sha256: sha("other artifact"),
                    external_reference: None,
                })
            },
            &ReleasePromotionOptions::default(),
            &verifier(),
        )
        .unwrap();
        assert_eq!(mismatch.outcome, ReleasePromotionOutcome::Unknown);
    }

    #[test]
    fn approval_timeout_returns_without_promotion_while_bounded_callback_finishes_later() {
        let (_directory, input) = fixture();
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let release_callback = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let authorizer_release = release_callback.clone();
        let (started_sender, started_receiver) = std::sync::mpsc::channel();
        let (finished_sender, finished_receiver) = std::sync::mpsc::channel();
        let authorizer = move |_request: &ReleaseApprovalRequest| {
            let _ = started_sender.send(());
            while !authorizer_release.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(1));
            }
            let _ = finished_sender.send(());
            Ok(ReleaseApprovalDecision::Denied)
        };
        let promotion_calls = std::sync::Arc::new(AtomicUsize::new(0));
        let promotion_count = promotion_calls.clone();
        let promoter = move |_request: &ReleasePromotionRequest| {
            promotion_count.fetch_add(1, Ordering::Relaxed);
            Ok(ReleasePromotionAcknowledgement::Failed {
                external_reference: None,
            })
        };

        let result = promote_release_manifest_with_authorization_timeout(
            &input.repository_path,
            &manifest,
            &authorizer,
            &promoter,
            &ReleasePromotionOptions::default(),
            &verifier(),
            Duration::from_millis(25),
        )
        .unwrap();
        let callback_started = started_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();
        release_callback.store(true, Ordering::Release);
        let callback_finished = finished_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();

        assert_eq!(result.outcome, ReleasePromotionOutcome::Unknown);
        assert!(callback_started);
        assert!(callback_finished);
        assert_eq!(promotion_calls.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn promotion_timeout_returns_unknown_once_and_callback_may_finish_later() {
        let (_directory, input) = fixture();
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let release_callback = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let promoter_release = release_callback.clone();
        let (started_sender, started_receiver) = std::sync::mpsc::channel();
        let (finished_sender, finished_receiver) = std::sync::mpsc::channel();
        let promotion_calls = std::sync::Arc::new(AtomicUsize::new(0));
        let call_count = promotion_calls.clone();
        let promoter = move |request: &ReleasePromotionRequest| {
            call_count.fetch_add(1, Ordering::Relaxed);
            let _ = started_sender.send(());
            while !promoter_release.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(1));
            }
            let _ = finished_sender.send(());
            Ok(ReleasePromotionAcknowledgement::Succeeded {
                artifact_sha256: request.artifact_sha256.clone(),
                external_reference: Some("late:completion".into()),
            })
        };
        let options = ReleasePromotionOptions {
            timeout_ms: Some(1_000),
        };
        let result = promote_release_manifest_with_authorization_timeout(
            &input.repository_path,
            &manifest,
            &|_: &ReleaseApprovalRequest| {
                Ok(ReleaseApprovalDecision::Approved {
                    approval_id: "approval-timeout".into(),
                    approved_by: "manager".into(),
                    approved_at: "2026-11-17T12:00:00Z".into(),
                })
            },
            &promoter,
            &options,
            &verifier(),
            Duration::from_millis(100),
        )
        .unwrap();
        let callback_started = started_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();
        release_callback.store(true, Ordering::Release);
        let callback_finished = finished_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();

        assert_eq!(result.outcome, ReleasePromotionOutcome::Unknown);
        assert!(result.summary.contains("timed out"));
        assert!(callback_started);
        assert!(callback_finished);
        assert_eq!(promotion_calls.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn timed_out_signature_verification_fails_closed_and_may_finish_later() {
        let release_callback = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let verifier_release = release_callback.clone();
        let (started_sender, started_receiver) = std::sync::mpsc::channel();
        let (finished_sender, finished_receiver) = std::sync::mpsc::channel();
        let verifier = move |_request: &ReleaseSignatureVerificationRequest|
            -> Result<ReleaseSignatureVerification, String> {
            let _ = started_sender.send(());
            while !verifier_release.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(1));
            }
            let _ = finished_sender.send(());
            Ok(ReleaseSignatureVerification {
                signature_verified: true,
                artifact_sha256: sha("verified bytes"),
            })
        };
        let request = ReleaseSignatureVerificationRequest {
            repository_path: PathBuf::new(),
            artifact_path: "artifact.bin".into(),
            bundle_path: "signature.bundle".into(),
            trust: ReleaseSignaturePolicy::Keyless {
                certificate_identity: "https://example.test/release".into(),
                oidc_issuer: "https://issuer.example.test".into(),
            },
        };

        let result = run_signature_verifier(&verifier, request, Duration::from_millis(25));
        let callback_started = started_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();
        release_callback.store(true, Ordering::Release);
        let callback_finished = finished_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();

        assert!(result.unwrap_err().contains("failed or timed out"));
        assert!(callback_started);
        assert!(callback_finished);
    }

    #[test]
    fn strict_schema_and_public_key_digest_are_rechecked_before_authorization() {
        let (_directory, mut input) = fixture();
        input.signature_trust = ReleaseSignaturePolicy::PublicKey {
            public_key_path: "public.pem".into(),
        };
        let manifest = create_release_manifest(&input, &verifier())
            .unwrap()
            .manifest;
        let mut value = serde_json::to_value(&manifest).unwrap();
        value["unexpected"] = Value::Bool(true);
        assert!(parse_release_manifest(value).is_err());
        let mut null_digest = serde_json::to_value(&manifest).unwrap();
        null_digest["checks"][0]["artifactSha256"] = Value::Null;
        assert!(parse_release_manifest(null_digest).is_err());
        fs::write(input.repository_path.join("public.pem"), "key changed").unwrap();
        let approvals = std::sync::Arc::new(AtomicUsize::new(0));
        let approval_count = approvals.clone();
        let result = promote_release_manifest(
            &input.repository_path,
            &manifest,
            &move |_: &ReleaseApprovalRequest| {
                approval_count.fetch_add(1, Ordering::Relaxed);
                Ok(ReleaseApprovalDecision::Denied)
            },
            &|_: &ReleasePromotionRequest| panic!("must not publish"),
            &ReleasePromotionOptions::default(),
            &verifier(),
        );
        assert!(result.unwrap_err().contains("public key changed"));
        assert_eq!(approvals.load(Ordering::Relaxed), 0);
    }
}
