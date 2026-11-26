//! Host-authorized signing plans for repository-contained release artifacts.

use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::Duration;
use url::Url;

const MAX_SIGNATURE_EVIDENCE_BYTES: usize = 16 * 1024;
const MAX_SIGNER_PATH_BYTES: usize = 4096;

const MAX_PENDING_CALLBACKS: usize = 8;
const MIN_CALLBACK_TIMEOUT: Duration = Duration::from_secs(1);
const MAX_CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);
static PENDING_CALLBACKS: CallbackSlots = CallbackSlots::new();

struct CallbackSlots {
    pending: std::sync::atomic::AtomicUsize,
}

impl CallbackSlots {
    const fn new() -> Self {
        Self {
            pending: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    fn acquire(&'static self) -> Option<CallbackSlot> {
        let mut pending = self.pending.load(std::sync::atomic::Ordering::Acquire);
        loop {
            if pending >= MAX_PENDING_CALLBACKS {
                return None;
            }
            match self.pending.compare_exchange_weak(
                pending,
                pending + 1,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            ) {
                Ok(_) => return Some(CallbackSlot { slots: self }),
                Err(actual) => pending = actual,
            }
        }
    }
}

struct CallbackSlot {
    slots: &'static CallbackSlots,
}

impl Drop for CallbackSlot {
    fn drop(&mut self) {
        self.slots
            .pending
            .fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}

/// Supported signing provider. Each variant maps to a distinct signing-plan type.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlatformSigner {
    Apple,
    Windows,
    Jvm,
    Android,
}

impl TryFrom<&str> for PlatformSigner {
    type Error = String;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "apple" => Ok(Self::Apple),
            "windows" => Ok(Self::Windows),
            "jvm" => Ok(Self::Jvm),
            "android" => Ok(Self::Android),
            _ => Err("Unsupported signing platform".into()),
        }
    }
}

/// Provider-specific signing instructions, kept explicit for authorization review.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProviderSigningPlan {
    Apple { destination: String },
    Windows { destination: String },
    Jvm { destination: String },
    Android { destination: String },
}

impl ProviderSigningPlan {
    #[must_use]
    pub fn platform(&self) -> PlatformSigner {
        match self {
            Self::Apple { .. } => PlatformSigner::Apple,
            Self::Windows { .. } => PlatformSigner::Windows,
            Self::Jvm { .. } => PlatformSigner::Jvm,
            Self::Android { .. } => PlatformSigner::Android,
        }
    }

    #[must_use]
    pub fn destination(&self) -> &str {
        match self {
            Self::Apple { destination }
            | Self::Windows { destination }
            | Self::Jvm { destination }
            | Self::Android { destination } => destination,
        }
    }
}

/// Immutable artifact identity that authorization and signing are bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformSigningPlan {
    pub provider: ProviderSigningPlan,
    pub repository_path: PathBuf,
    pub artifact_path: PathBuf,
    pub artifact_sha256: String,
}

/// Untrusted response from an injected provider signer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerOutput {
    /// Relative to the repository root, or an absolute path contained by it.
    pub signed_artifact_path: String,
    pub signature_evidence: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SigningOutcome {
    Signed,
    Denied,
    Incomplete,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformSigningResult {
    pub outcome: SigningOutcome,
    pub plan: PlatformSigningPlan,
    pub signed_artifact_path: Option<PathBuf>,
    pub signed_artifact_sha256: Option<String>,
    pub signature_evidence: Option<String>,
}

/// Injectable authorization, provider signer, and signature-verification boundary.
pub trait PlatformSigningRuntime: Send + Sync + 'static {
    fn authorize(&self, plan: &PlatformSigningPlan) -> Result<bool, String>;
    fn sign(&self, plan: &PlatformSigningPlan) -> Result<SignerOutput, String>;
    fn verify(
        &self,
        plan: &PlatformSigningPlan,
        signed_artifact_path: &Path,
        signed_artifact_sha256: &str,
        signature_evidence: &str,
    ) -> Result<bool, String>;
}

fn validate_destination(destination: &str) -> Result<(), String> {
    Url::parse(destination).map_err(|_| "Signing destination must be a valid URL".to_owned())?;
    Ok(())
}

fn provider_plan(platform: PlatformSigner, destination: String) -> ProviderSigningPlan {
    match platform {
        PlatformSigner::Apple => ProviderSigningPlan::Apple { destination },
        PlatformSigner::Windows => ProviderSigningPlan::Windows { destination },
        PlatformSigner::Jvm => ProviderSigningPlan::Jvm { destination },
        PlatformSigner::Android => ProviderSigningPlan::Android { destination },
    }
}

fn artifact_digest(path: &Path) -> Result<String, String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|_| "Signing artifact cannot be inspected".to_owned())?;
    if !metadata.file_type().is_file() {
        return Err("Signing artifact must be a regular non-symlink file".into());
    }
    let mut file = File::open(path).map_err(|_| "Signing artifact cannot be read".to_owned())?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 32 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Signing artifact cannot be read".to_owned())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn within(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok()
}

/// Resolve an artifact and bind its content digest before any credentials are accessed.
pub fn plan_platform_signing(
    platform: PlatformSigner,
    repository_path: &Path,
    artifact_path: &Path,
    destination: &str,
) -> Result<PlatformSigningPlan, String> {
    validate_destination(destination)?;
    if repository_path.as_os_str().is_empty() || artifact_path.as_os_str().is_empty() {
        return Err("Signing repository and artifact paths are required".into());
    }
    let repository_path = repository_path
        .canonicalize()
        .map_err(|_| "Signing repository path cannot be resolved".to_owned())?;
    let candidate = if artifact_path.is_absolute() {
        artifact_path.to_owned()
    } else {
        repository_path.join(artifact_path)
    };
    let artifact_path = candidate
        .canonicalize()
        .map_err(|_| "Signing artifact path cannot be resolved".to_owned())?;
    if !within(&repository_path, &artifact_path) {
        return Err("Signing artifact must resolve inside the repository".into());
    }
    let artifact_sha256 = artifact_digest(&artifact_path)?;
    Ok(PlatformSigningPlan {
        provider: provider_plan(platform, destination.to_owned()),
        repository_path,
        artifact_path,
        artifact_sha256,
    })
}

fn timed_call<T: Send + 'static>(
    timeout: Duration,
    call: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ()> {
    timed_call_with_slots(timeout, &PENDING_CALLBACKS, call)
}

fn timed_call_with_slots<T: Send + 'static>(
    timeout: Duration,
    slots: &'static CallbackSlots,
    call: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ()> {
    let slot = slots.acquire().ok_or(())?;
    let timeout = timeout.clamp(MIN_CALLBACK_TIMEOUT, MAX_CALLBACK_TIMEOUT);
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("platform-signing-boundary".into())
        .spawn(move || {
            let _slot = slot;
            let _ = sender.send(call());
        })
        .map_err(|_| ())?;
    receiver.recv_timeout(timeout).map_err(|_| ())
}

fn empty_result(outcome: SigningOutcome, plan: PlatformSigningPlan) -> PlatformSigningResult {
    PlatformSigningResult {
        outcome,
        plan,
        signed_artifact_path: None,
        signed_artifact_sha256: None,
        signature_evidence: None,
    }
}

fn safe_signed_path(repository: &Path, supplied_path: &str) -> Option<PathBuf> {
    if supplied_path.is_empty()
        || supplied_path.len() > MAX_SIGNER_PATH_BYTES
        || supplied_path.contains('\0')
    {
        return None;
    }
    let supplied = Path::new(supplied_path);
    // Reject lexical parent traversal even when resolution would remain in the repository.
    if supplied
        .components()
        .any(|part| part == Component::ParentDir)
    {
        return None;
    }
    let candidate = if supplied.is_absolute() {
        supplied.to_owned()
    } else {
        repository.join(supplied)
    };
    let resolved = candidate.canonicalize().ok()?;
    if !within(repository, &resolved) {
        return None;
    }
    Some(resolved)
}

/// Authorize first, invoke the provider once, and verify the produced artifact under a hard wait bound.
pub fn sign_platform_artifact(
    plan: &PlatformSigningPlan,
    runtime: Arc<dyn PlatformSigningRuntime>,
    timeout: Duration,
) -> Result<PlatformSigningResult, String> {
    if plan.provider.destination().is_empty() {
        return Err("Invalid platform signing plan".into());
    }
    validate_destination(plan.provider.destination())?;
    if !plan
        .artifact_sha256
        .bytes()
        .all(|byte| byte.is_ascii_hexdigit())
        || plan.artifact_sha256.len() != 64
    {
        return Err("Invalid planned signing digest".into());
    }
    let repository = plan
        .repository_path
        .canonicalize()
        .map_err(|_| "Signing repository path cannot be resolved".to_owned())?;
    let artifact = plan
        .artifact_path
        .canonicalize()
        .map_err(|_| "Signing artifact path cannot be resolved".to_owned())?;
    if !within(&repository, &artifact) {
        return Err("Signing artifact must resolve inside the repository".into());
    }
    if artifact_digest(&artifact)? != plan.artifact_sha256 {
        return Err("Signing artifact changed after planning".into());
    }
    let validated_plan = PlatformSigningPlan {
        repository_path: repository,
        artifact_path: artifact,
        ..plan.clone()
    };

    let authorize_runtime = Arc::clone(&runtime);
    let authorize_plan = validated_plan.clone();
    let authorized = timed_call(timeout, move || {
        authorize_runtime.authorize(&authorize_plan)
    })
    .unwrap_or(Err("authorization timed out".into()));
    match authorized {
        Ok(true) => {}
        Ok(false) => return Ok(empty_result(SigningOutcome::Denied, validated_plan)),
        Err(_) => return Ok(empty_result(SigningOutcome::Unknown, validated_plan)),
    }

    // Recheck after authorization so a changed input is never passed to a signer.
    if artifact_digest(&validated_plan.artifact_path)? != validated_plan.artifact_sha256 {
        return Err("Signing artifact changed after planning".into());
    }
    let sign_runtime = Arc::clone(&runtime);
    let sign_plan = validated_plan.clone();
    let signed = timed_call(timeout, move || sign_runtime.sign(&sign_plan));
    let signed = match signed {
        Ok(Ok(signed)) => signed,
        _ => return Ok(empty_result(SigningOutcome::Unknown, validated_plan)),
    };
    if signed.signature_evidence.trim().is_empty()
        || signed.signature_evidence.len() > MAX_SIGNATURE_EVIDENCE_BYTES
    {
        return Ok(empty_result(SigningOutcome::Incomplete, validated_plan));
    }
    let signed_path = match safe_signed_path(
        &validated_plan.repository_path,
        &signed.signed_artifact_path,
    ) {
        Some(path) => path,
        None => return Ok(empty_result(SigningOutcome::Incomplete, validated_plan)),
    };
    let signed_digest = match artifact_digest(&signed_path) {
        Ok(digest) => digest,
        Err(_) => return Ok(empty_result(SigningOutcome::Incomplete, validated_plan)),
    };
    let verify_runtime = Arc::clone(&runtime);
    let verify_plan = validated_plan.clone();
    let verify_path = signed_path.clone();
    let verify_digest = signed_digest.clone();
    let evidence = signed.signature_evidence.clone();
    let verified = timed_call(timeout, move || {
        verify_runtime.verify(&verify_plan, &verify_path, &verify_digest, &evidence)
    });
    if !matches!(verified, Ok(Ok(true))) {
        return Ok(empty_result(SigningOutcome::Incomplete, validated_plan));
    }
    Ok(PlatformSigningResult {
        outcome: SigningOutcome::Signed,
        plan: validated_plan,
        signed_artifact_path: Some(signed_path),
        signed_artifact_sha256: Some(signed_digest),
        signature_evidence: Some(signed.signature_evidence),
    })
}

#[cfg(test)]
mod tests {
    use super::{
        PlatformSigner, PlatformSigningPlan, PlatformSigningRuntime, ProviderSigningPlan,
        SignerOutput, SigningOutcome, plan_platform_signing, sign_platform_artifact,
    };
    use std::fs;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tempfile::tempdir;

    struct Runtime {
        authorized: bool,
        signer_output: SignerOutput,
        verified: bool,
        sign_calls: AtomicUsize,
    }

    impl PlatformSigningRuntime for Runtime {
        fn authorize(&self, plan: &PlatformSigningPlan) -> Result<bool, String> {
            assert_eq!(plan.provider.destination(), "https://release.example.test/");
            Ok(self.authorized)
        }

        fn sign(&self, _plan: &PlatformSigningPlan) -> Result<SignerOutput, String> {
            self.sign_calls.fetch_add(1, Ordering::SeqCst);
            Ok(self.signer_output.clone())
        }

        fn verify(
            &self,
            _plan: &PlatformSigningPlan,
            _signed_artifact_path: &Path,
            signed_artifact_sha256: &str,
            _signature_evidence: &str,
        ) -> Result<bool, String> {
            assert_eq!(signed_artifact_sha256.len(), 64);
            Ok(self.verified)
        }
    }

    fn runtime(authorized: bool, verified: bool) -> Arc<Runtime> {
        Arc::new(Runtime {
            authorized,
            signer_output: SignerOutput {
                signed_artifact_path: "signed.apk".into(),
                signature_evidence: "certificate-sha256:abc".into(),
            },
            verified,
            sign_calls: AtomicUsize::new(0),
        })
    }

    fn fixture() -> (tempfile::TempDir, PlatformSigningPlan) {
        let directory = tempdir().unwrap();
        fs::write(directory.path().join("unsigned.apk"), b"unsigned package").unwrap();
        fs::write(directory.path().join("signed.apk"), b"signed package").unwrap();
        let plan = plan_platform_signing(
            PlatformSigner::Android,
            directory.path(),
            Path::new("unsigned.apk"),
            "https://release.example.test/",
        )
        .unwrap();
        (directory, plan)
    }

    #[test]
    fn supported_platforms_have_explicit_provider_plans() {
        assert_eq!(PlatformSigner::try_from("apple"), Ok(PlatformSigner::Apple));
        assert_eq!(
            PlatformSigner::try_from("windows"),
            Ok(PlatformSigner::Windows)
        );
        assert_eq!(PlatformSigner::try_from("jvm"), Ok(PlatformSigner::Jvm));
        assert_eq!(
            PlatformSigner::try_from("android"),
            Ok(PlatformSigner::Android)
        );
        assert!(PlatformSigner::try_from("linux").is_err());
        assert_eq!(
            super::provider_plan(
                PlatformSigner::Apple,
                "https://release.example.test/".into()
            ),
            ProviderSigningPlan::Apple {
                destination: "https://release.example.test/".into()
            }
        );
    }

    #[test]
    fn signs_verified_artifact_and_denial_never_invokes_signer() {
        let (_directory, plan) = fixture();
        let accepted = runtime(true, true);
        let result =
            sign_platform_artifact(&plan, accepted.clone(), Duration::from_secs(1)).unwrap();
        assert_eq!(result.outcome, SigningOutcome::Signed);
        assert_ne!(
            result.signed_artifact_sha256.as_deref(),
            Some(plan.artifact_sha256.as_str())
        );
        assert_eq!(accepted.sign_calls.load(Ordering::SeqCst), 1);

        let denied = runtime(false, false);
        let result = sign_platform_artifact(&plan, denied.clone(), Duration::from_secs(1)).unwrap();
        assert_eq!(result.outcome, SigningOutcome::Denied);
        assert_eq!(denied.sign_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn digest_drift_and_failed_verification_are_fail_closed() {
        let (_directory, plan) = fixture();
        fs::write(&plan.artifact_path, b"replaced artifact").unwrap();
        let verified_runtime = runtime(true, true);
        assert!(
            sign_platform_artifact(&plan, verified_runtime.clone(), Duration::from_secs(1))
                .unwrap_err()
                .contains("changed after planning")
        );
        assert_eq!(verified_runtime.sign_calls.load(Ordering::SeqCst), 0);

        let (_directory, fresh) = fixture();
        let result =
            sign_platform_artifact(&fresh, runtime(true, false), Duration::from_secs(1)).unwrap();
        assert_eq!(result.outcome, SigningOutcome::Incomplete);
    }

    #[test]
    fn outside_or_unverified_signer_output_is_incomplete() {
        let (_directory, plan) = fixture();
        let failed_verification = runtime(true, false);
        let result =
            sign_platform_artifact(&plan, failed_verification, Duration::from_secs(1)).unwrap();
        assert_eq!(result.outcome, SigningOutcome::Incomplete);

        let escaping = Arc::new(Runtime {
            authorized: true,
            signer_output: SignerOutput {
                signed_artifact_path: "../outside.apk".into(),
                signature_evidence: "signature".into(),
            },
            verified: true,
            sign_calls: AtomicUsize::new(0),
        });
        let result = sign_platform_artifact(&plan, escaping, Duration::from_secs(1)).unwrap();
        assert_eq!(result.outcome, SigningOutcome::Incomplete);
    }

    #[test]
    fn rejects_invalid_destination_and_artifact_outside_repository() {
        let directory = tempdir().unwrap();
        fs::write(directory.path().join("artifact"), b"package").unwrap();
        assert!(
            plan_platform_signing(
                PlatformSigner::Jvm,
                directory.path(),
                Path::new("artifact"),
                "not a URL",
            )
            .is_err()
        );
        assert!(
            plan_platform_signing(
                PlatformSigner::Jvm,
                directory.path(),
                Path::new("../outside"),
                "https://release.example.test/",
            )
            .is_err()
        );
    }

    #[test]
    fn callback_slots_cap_pending_work_and_timeout_is_bounded() {
        static TEST_CALLBACK_SLOTS: super::CallbackSlots = super::CallbackSlots::new();
        let mut permits = Vec::new();
        for _ in 0..super::MAX_PENDING_CALLBACKS {
            permits.push(TEST_CALLBACK_SLOTS.acquire().expect("capacity available"));
        }
        assert!(super::timed_call_with_slots(Duration::MAX, &TEST_CALLBACK_SLOTS, || (),).is_err());
        drop(permits);

        assert_eq!(
            Duration::MAX.clamp(super::MIN_CALLBACK_TIMEOUT, super::MAX_CALLBACK_TIMEOUT),
            super::MAX_CALLBACK_TIMEOUT
        );
        assert_eq!(
            super::timed_call_with_slots(Duration::from_secs(1), &TEST_CALLBACK_SLOTS, || 7),
            Ok(7)
        );
    }
}
