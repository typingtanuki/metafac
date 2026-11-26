use crate::command_output::{
    CapturedCommand, CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

pub const DEFAULT_KUBERNETES_DEPLOYMENT_TIMEOUT_MS: u64 = 300_000;
pub const MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS: u64 = 300_000;
const MAX_KUBECTL_OUTPUT_BYTES: usize = 1_048_576;
const INSPECTION_TIMEOUT_MS: u64 = 5_000;
const AUTHORIZATION_TIMEOUT_MS: u64 = 30_000;
const MAX_CONCURRENT_AUTHORIZATIONS: usize = 16;
static ACTIVE_AUTHORIZATIONS: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KubernetesDeploymentTarget {
    pub context: String,
    pub namespace: String,
    pub deployment: String,
    pub container: String,
}

#[derive(Clone, Debug)]
pub struct KubernetesDeploymentOptions {
    pub kubeconfig_path: PathBuf,
    pub target: KubernetesDeploymentTarget,
    pub image: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct KubernetesDeploymentInspectionOptions {
    pub kubeconfig_path: PathBuf,
    pub target: KubernetesDeploymentTarget,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KubernetesDeploymentState {
    pub target: KubernetesDeploymentTarget,
    pub image: String,
    pub resource_version: String,
    pub generation: u64,
    pub observed_generation: u64,
    pub replicas: u64,
    pub updated_replicas: u64,
    pub ready_replicas: u64,
    pub available_replicas: u64,
    pub ready: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KubernetesDeploymentAuthorizationRequest {
    pub operation: &'static str,
    pub target: KubernetesDeploymentTarget,
    pub image: String,
    pub artifact_digest: String,
    pub current_image: String,
    pub current_generation: u64,
    pub candidate_sha256: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KubernetesDeploymentAuthorizationDecision {
    Denied,
    Approved {
        candidate_sha256: String,
        approval_id: String,
        approved_by: String,
        approved_at: String,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KubernetesDeploymentAuthorizationError {
    Failed,
    TimedOut,
    Unavailable,
}

impl std::fmt::Display for KubernetesDeploymentAuthorizationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::Failed => "Kubernetes deployment authorization failed",
            Self::TimedOut => "Kubernetes deployment authorization timed out",
            Self::Unavailable => "Kubernetes deployment authorization is unavailable",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for KubernetesDeploymentAuthorizationError {}

pub trait KubernetesDeploymentAuthorizer: Send + Sync + 'static {
    fn authorize(
        &self,
        request: &KubernetesDeploymentAuthorizationRequest,
        timeout_ms: u64,
    ) -> Result<KubernetesDeploymentAuthorizationDecision, KubernetesDeploymentAuthorizationError>;
}

impl<F> KubernetesDeploymentAuthorizer for F
where
    F: Fn(
            &KubernetesDeploymentAuthorizationRequest,
            u64,
        ) -> Result<
            KubernetesDeploymentAuthorizationDecision,
            KubernetesDeploymentAuthorizationError,
        > + Send
        + Sync
        + 'static,
{
    fn authorize(
        &self,
        request: &KubernetesDeploymentAuthorizationRequest,
        timeout_ms: u64,
    ) -> Result<KubernetesDeploymentAuthorizationDecision, KubernetesDeploymentAuthorizationError>
    {
        self(request, timeout_ms)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KubernetesDeploymentResult {
    pub outcome: KubernetesDeploymentOutcome,
    pub target: KubernetesDeploymentTarget,
    pub image: String,
    pub artifact_digest: String,
    pub state: Option<KubernetesDeploymentState>,
    pub approval_id: Option<String>,
    pub summary: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KubernetesDeploymentOutcome {
    Deployed,
    AlreadyCurrent,
    Denied,
    Failed,
    Unknown,
}
struct ValidatedOptions {
    kubeconfig_path: PathBuf,
    target: KubernetesDeploymentTarget,
    image: String,
    artifact_digest: String,
    timeout_ms: u64,
}

fn required_text(value: &str, label: &str, maximum_length: usize) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > maximum_length || value.contains(['\0', '\r', '\n'])
    {
        return Err(format!("{label} is required and must be valid text"));
    }
    Ok(())
}

fn dns_label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 63
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .as_bytes()
            .last()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn validate_target(
    target: &KubernetesDeploymentTarget,
) -> Result<KubernetesDeploymentTarget, String> {
    required_text(&target.context, "Kubernetes context", 512)?;
    required_text(&target.namespace, "Kubernetes namespace", 63)?;
    required_text(&target.deployment, "Kubernetes deployment", 253)?;
    required_text(&target.container, "Kubernetes container", 63)?;
    if !target.context.as_bytes()[0].is_ascii_alphanumeric()
        || !target
            .context
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:/-".contains(&b))
    {
        return Err("Kubernetes context name is invalid".into());
    }
    if !dns_label(&target.namespace) {
        return Err("Kubernetes namespace must be a DNS label".into());
    }
    let deployment_ok = !target.deployment.is_empty()
        && target.deployment.len() <= 253
        && target.deployment.as_bytes()[0].is_ascii_alphanumeric()
        && target
            .deployment
            .as_bytes()
            .last()
            .is_some_and(u8::is_ascii_alphanumeric)
        && target
            .deployment
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.');
    if !deployment_ok {
        return Err("Kubernetes deployment name must be a DNS subdomain".into());
    }
    if !dns_label(&target.container) {
        return Err("Kubernetes container name must be a DNS label".into());
    }
    Ok(target.clone())
}

fn image_digest(image: &str) -> Result<String, String> {
    required_text(image, "Container image", 2_048)?;
    let Some((name, digest)) = image.rsplit_once("@sha256:") else {
        return Err("Container image must be pinned to a lowercase SHA-256 digest".into());
    };
    let valid_name = !name.is_empty()
        && (name.as_bytes()[0].is_ascii_lowercase() || name.as_bytes()[0].is_ascii_digit())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._/:+-".contains(&b));
    if !valid_name
        || digest.len() != 64
        || !digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Container image must be pinned to a lowercase SHA-256 digest".into());
    }
    Ok(digest.to_owned())
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<u64, String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_KUBERNETES_DEPLOYMENT_TIMEOUT_MS);
    if !(1_000..=MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Kubernetes deployment timeout must be between 1000 and {MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

fn validate_kubeconfig_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("Kubeconfig path must be absolute".into());
    }
    let canonical = path.canonicalize().ok();
    let Some(canonical) = canonical.filter(|p| p.is_file()) else {
        return Err("Kubeconfig path must resolve to a readable regular file".into());
    };
    File::open(&canonical)
        .map_err(|_| "Kubeconfig path must resolve to a readable regular file".to_owned())?;
    Ok(canonical)
}

fn validate_options(options: &KubernetesDeploymentOptions) -> Result<ValidatedOptions, String> {
    Ok(ValidatedOptions {
        kubeconfig_path: validate_kubeconfig_path(&options.kubeconfig_path)?,
        target: validate_target(&options.target)?,
        image: options.image.clone(),
        artifact_digest: image_digest(&options.image)?,
        timeout_ms: validate_timeout(options.timeout_ms)?,
    })
}
fn validate_inspection_options(
    options: &KubernetesDeploymentInspectionOptions,
) -> Result<ValidatedOptions, String> {
    Ok(ValidatedOptions {
        kubeconfig_path: validate_kubeconfig_path(&options.kubeconfig_path)?,
        target: validate_target(&options.target)?,
        image: String::new(),
        artifact_digest: String::new(),
        timeout_ms: validate_timeout(options.timeout_ms)?,
    })
}

fn scope_args(input: &ValidatedOptions) -> Vec<String> {
    vec![
        format!("--kubeconfig={}", input.kubeconfig_path.display()),
        format!("--context={}", input.target.context),
        format!("--namespace={}", input.target.namespace),
    ]
}

fn run_kubectl(
    runner: &dyn CapturedCommandRunner,
    input: &ValidatedOptions,
    command: &[String],
    timeout_ms: u64,
) -> Result<CapturedCommand, String> {
    let mut args = scope_args(input);
    args.extend_from_slice(command);
    let cwd = std::env::current_dir().map_err(|_| "Kubernetes command could not be executed")?;
    runner
        .run(&CapturedCommandOptions {
            file: "kubectl".into(),
            args,
            cwd,
            timeout_ms: timeout_ms.max(1),
            max_output_bytes: MAX_KUBECTL_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| "Kubernetes command could not be executed".into())
}

fn safe_stdout(result: &CapturedCommand) -> Result<&str, String> {
    if result.stdout_truncated || result.stdout.len() > MAX_KUBECTL_OUTPUT_BYTES {
        return Err("Kubernetes deployment response exceeded the output limit".into());
    }
    Ok(&result.stdout)
}

fn parse_state(
    output: &str,
    target: &KubernetesDeploymentTarget,
) -> Result<KubernetesDeploymentState, String> {
    if output.len() > MAX_KUBECTL_OUTPUT_BYTES {
        return Err("Kubernetes deployment response exceeded the output limit".into());
    }
    let object: Value = serde_json::from_str(output)
        .map_err(|_| "Kubernetes deployment returned malformed JSON".to_owned())?;
    let metadata = object.get("metadata").and_then(Value::as_object);
    let spec = object.get("spec").and_then(Value::as_object);
    let template_spec = spec
        .and_then(|s| s.get("template"))
        .and_then(|v| v.get("spec"))
        .and_then(Value::as_object);
    let status = object.get("status").and_then(Value::as_object);
    let containers = template_spec
        .and_then(|v| v.get("containers"))
        .and_then(Value::as_array);
    if metadata.and_then(|m| m.get("name")).and_then(Value::as_str)
        != Some(target.deployment.as_str())
        || metadata
            .and_then(|m| m.get("namespace"))
            .and_then(Value::as_str)
            != Some(target.namespace.as_str())
        || containers.is_none()
    {
        return Err("Kubernetes returned a different or malformed deployment target".into());
    }
    let matches: Vec<_> = containers
        .unwrap()
        .iter()
        .filter(|container| {
            container.get("name").and_then(Value::as_str) == Some(target.container.as_str())
        })
        .collect();
    if matches.len() != 1 {
        return Err(
            "Kubernetes deployment does not contain exactly one selected container image".into(),
        );
    }
    let image = matches[0]
        .get("image")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            "Kubernetes deployment does not contain exactly one selected container image".to_owned()
        })?;
    let resource_version = metadata
        .and_then(|m| m.get("resourceVersion"))
        .and_then(Value::as_str)
        .unwrap_or("");
    required_text(resource_version, "Kubernetes resource version", 512)?;
    let count = |value: Option<&Value>, label: &str, default: u64| -> Result<u64, String> {
        match value {
            None => Ok(default),
            Some(value) => value
                .as_u64()
                .filter(|number| *number <= 9_007_199_254_740_991)
                .ok_or_else(|| format!("Kubernetes deployment returned an invalid {label}")),
        }
    };
    let generation = count(metadata.and_then(|m| m.get("generation")), "generation", 0)?;
    if generation < 1 {
        return Err("Kubernetes deployment returned an invalid generation".into());
    }
    let replicas = count(spec.and_then(|s| s.get("replicas")), "replica count", 1)?;
    let observed_generation = count(
        status.and_then(|s| s.get("observedGeneration")),
        "observed generation",
        0,
    )?;
    let updated_replicas = count(
        status.and_then(|s| s.get("updatedReplicas")),
        "updated replicas",
        0,
    )?;
    let ready_replicas = count(
        status.and_then(|s| s.get("readyReplicas")),
        "ready replicas",
        0,
    )?;
    let available_replicas = count(
        status.and_then(|s| s.get("availableReplicas")),
        "available replicas",
        0,
    )?;
    let ready = replicas > 0
        && observed_generation >= generation
        && updated_replicas >= replicas
        && ready_replicas >= replicas
        && available_replicas >= replicas;
    Ok(KubernetesDeploymentState {
        target: target.clone(),
        image: image.to_owned(),
        resource_version: resource_version.to_owned(),
        generation,
        observed_generation,
        replicas,
        updated_replicas,
        ready_replicas,
        available_replicas,
        ready,
    })
}

fn inspect(
    input: &ValidatedOptions,
    timeout_ms: u64,
    runner: &dyn CapturedCommandRunner,
) -> Result<KubernetesDeploymentState, String> {
    let result = run_kubectl(
        runner,
        input,
        &[
            "get".into(),
            "deployment".into(),
            input.target.deployment.clone(),
            "--output=json".into(),
        ],
        timeout_ms,
    )?;
    if result.timed_out {
        return Err("Kubernetes deployment inspection timed out".into());
    }
    if let Some(code) = result.launch_error_code.as_deref() {
        if ["ENOENT", "EACCES", "ENOTDIR"].contains(&code) {
            return Err(format!("Could not launch kubectl ({code})"));
        }
        return Err("Kubernetes deployment inspection failed".into());
    }
    if result.exit_code != 0 {
        return Err("Kubernetes deployment inspection failed".into());
    }
    let output = safe_stdout(&result)?;
    if output.is_empty() {
        return Err("Kubernetes deployment response was empty".into());
    }
    parse_state(output, &input.target)
}

pub fn inspect_kubernetes_deployment(
    options: &KubernetesDeploymentInspectionOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<KubernetesDeploymentState, String> {
    let input = validate_inspection_options(options)?;
    inspect(&input, input.timeout_ms, runner)
}

fn candidate_digest(request: &KubernetesDeploymentAuthorizationRequest) -> String {
    let json = format!(
        "{{\"operation\":{},\"target\":{{\"context\":{},\"namespace\":{},\"deployment\":{},\"container\":{}}},\"image\":{},\"artifactDigest\":{},\"currentImage\":{},\"currentGeneration\":{}}}",
        serde_json::to_string(request.operation).expect("string serializes"),
        serde_json::to_string(&request.target.context).expect("string serializes"),
        serde_json::to_string(&request.target.namespace).expect("string serializes"),
        serde_json::to_string(&request.target.deployment).expect("string serializes"),
        serde_json::to_string(&request.target.container).expect("string serializes"),
        serde_json::to_string(&request.image).expect("string serializes"),
        serde_json::to_string(&request.artifact_digest).expect("string serializes"),
        serde_json::to_string(&request.current_image).expect("string serializes"),
        request.current_generation,
    );
    format!("{:x}", Sha256::digest(json.as_bytes()))
}

fn make_result(
    input: &ValidatedOptions,
    outcome: KubernetesDeploymentOutcome,
    summary: &str,
    state: Option<KubernetesDeploymentState>,
    approval_id: Option<String>,
) -> KubernetesDeploymentResult {
    KubernetesDeploymentResult {
        outcome,
        target: input.target.clone(),
        image: input.image.clone(),
        artifact_digest: input.artifact_digest.clone(),
        state,
        approval_id,
        summary: summary.into(),
    }
}
fn remaining(deadline: Instant) -> u64 {
    deadline
        .saturating_duration_since(Instant::now())
        .as_millis()
        .min(u64::MAX as u128) as u64
}
fn valid_approval_text(value: &str, maximum: usize, allow_empty: bool) -> bool {
    value.len() <= maximum
        && (allow_empty || !value.trim().is_empty())
        && !value.contains(['\0', '\r', '\n'])
}
struct AuthorizationSlot;

impl Drop for AuthorizationSlot {
    fn drop(&mut self) {
        ACTIVE_AUTHORIZATIONS.fetch_sub(1, Ordering::AcqRel);
    }
}

fn reserve_authorization_slot() -> Option<AuthorizationSlot> {
    let mut active = ACTIVE_AUTHORIZATIONS.load(Ordering::Acquire);
    loop {
        if active >= MAX_CONCURRENT_AUTHORIZATIONS {
            return None;
        }
        match ACTIVE_AUTHORIZATIONS.compare_exchange_weak(
            active,
            active + 1,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => return Some(AuthorizationSlot),
            Err(updated) => active = updated,
        }
    }
}

fn bounded_authorization(
    authorizer: Arc<dyn KubernetesDeploymentAuthorizer>,
    request: KubernetesDeploymentAuthorizationRequest,
    timeout_ms: u64,
) -> Result<KubernetesDeploymentAuthorizationDecision, KubernetesDeploymentAuthorizationError> {
    let slot =
        reserve_authorization_slot().ok_or(KubernetesDeploymentAuthorizationError::Unavailable)?;
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("kubernetes-deployment-authorization".into())
        .spawn(move || {
            let _slot = slot;
            let result = authorizer.authorize(&request, timeout_ms);
            let _ = sender.send(result);
        })
        .map_err(|_| KubernetesDeploymentAuthorizationError::Unavailable)?;
    match receiver.recv_timeout(Duration::from_millis(timeout_ms)) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Err(KubernetesDeploymentAuthorizationError::TimedOut)
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(KubernetesDeploymentAuthorizationError::Failed)
        }
    }
}

/// Deploys only after host authorization and fresh state preconditions.
///
/// Authorization runs on a bounded worker. A timeout returns `Failed` without
/// a deployment write, but cannot cancel a callback that ignores its budget;
/// that callback may still be running, so callers must not retry blindly.
pub fn deploy_kubernetes_image(
    options: &KubernetesDeploymentOptions,
    authorizer: Arc<dyn KubernetesDeploymentAuthorizer>,
    runner: &dyn CapturedCommandRunner,
) -> Result<KubernetesDeploymentResult, String> {
    let input = validate_options(options)?;
    let deadline = Instant::now() + Duration::from_millis(input.timeout_ms);
    let reserve_inspection = INSPECTION_TIMEOUT_MS.min((input.timeout_ms / 4).max(1));
    let before = match inspect(
        &input,
        INSPECTION_TIMEOUT_MS.min(remaining(deadline)),
        runner,
    ) {
        Ok(state) => state,
        Err(_) => {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Failed,
                "Initial Kubernetes state inspection failed; no deployment write was attempted",
                None,
                None,
            ));
        }
    };
    if before.image == input.image {
        return Ok(if before.ready {
            make_result(
                &input,
                KubernetesDeploymentOutcome::AlreadyCurrent,
                "The selected digest is already deployed and ready",
                Some(before),
                None,
            )
        } else {
            make_result(
                &input,
                KubernetesDeploymentOutcome::Unknown,
                "The selected digest is present but the deployment is not ready; inspect before retrying",
                Some(before),
                None,
            )
        });
    }
    let authorization_budget =
        AUTHORIZATION_TIMEOUT_MS.min(remaining(deadline).saturating_sub(reserve_inspection));
    if authorization_budget < 1 {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Failed,
            "Deployment deadline expired before authorization; no deployment write was attempted",
            Some(before),
            None,
        ));
    }
    let mut request = KubernetesDeploymentAuthorizationRequest {
        operation: "deploy-kubernetes-image",
        target: input.target.clone(),
        image: input.image.clone(),
        artifact_digest: input.artifact_digest.clone(),
        current_image: before.image.clone(),
        current_generation: before.generation,
        candidate_sha256: String::new(),
    };
    request.candidate_sha256 = candidate_digest(&request);
    let decision = match bounded_authorization(authorizer, request.clone(), authorization_budget) {
        Ok(decision) if remaining(deadline) > reserve_inspection => decision,
        _ => {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Failed,
                "Deployment authorization failed or timed out; no deployment write was attempted",
                Some(before),
                None,
            ));
        }
    };
    let approval_id = match decision {
        KubernetesDeploymentAuthorizationDecision::Denied => {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Denied,
                "Kubernetes deployment was denied",
                Some(before),
                None,
            ));
        }
        KubernetesDeploymentAuthorizationDecision::Approved {
            candidate_sha256,
            approval_id,
            approved_by,
            approved_at,
        } => {
            if candidate_sha256 != request.candidate_sha256
                || !valid_approval_text(&approval_id, 512, false)
                || !valid_approval_text(&approved_by, 512, false)
                || !valid_approval_text(&approved_at, 128, true)
                || chrono::DateTime::parse_from_rfc3339(&approved_at).is_err()
            {
                return Ok(make_result(
                    &input,
                    KubernetesDeploymentOutcome::Failed,
                    "Deployment authorization was invalid; no deployment write was attempted",
                    Some(before),
                    None,
                ));
            }
            approval_id
        }
    };
    let precondition_budget = remaining(deadline).saturating_sub(reserve_inspection);
    if precondition_budget < 1 {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Failed,
            "Deployment deadline expired before the authorized write",
            Some(before),
            Some(approval_id),
        ));
    }
    let current = match inspect(
        &input,
        INSPECTION_TIMEOUT_MS.min(precondition_budget),
        runner,
    ) {
        Ok(state) => state,
        Err(_) => {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Failed,
                "Could not revalidate Kubernetes state after authorization; no write was attempted",
                Some(before),
                Some(approval_id),
            ));
        }
    };
    if current.image == input.image && current.ready {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::AlreadyCurrent,
            "The selected digest became ready before the write",
            Some(current),
            Some(approval_id),
        ));
    }
    if current.image != before.image || current.generation != before.generation {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Failed,
            "Kubernetes deployment changed after authorization; no write was attempted",
            Some(current),
            Some(approval_id),
        ));
    }
    let patch = json!({ "metadata": { "resourceVersion": current.resource_version }, "spec": { "template": { "spec": { "containers": [{ "name": input.target.container, "image": input.image }] } } } });
    let patch_budget = remaining(deadline).saturating_sub(reserve_inspection);
    if patch_budget < 1 {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Failed,
            "Deployment deadline expired before the Kubernetes write",
            Some(current),
            Some(approval_id),
        ));
    }
    let patch_json = serde_json::to_string(&patch).expect("JSON value serializes");
    let (patch_result, mut patch_command_error) = match run_kubectl(
        runner,
        &input,
        &[
            "patch".into(),
            format!("deployment/{}", input.target.deployment),
            "--type=strategic".into(),
            format!("--patch={patch_json}"),
            "--output=name".into(),
        ],
        patch_budget,
    ) {
        Ok(result) => (result, false),
        Err(_) => (
            CapturedCommand {
                exit_code: -1,
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            },
            true,
        ),
    };
    patch_command_error |= patch_result.stdout_truncated || patch_result.stderr_truncated;
    if let Some(code) = patch_result.launch_error_code.as_deref() {
        if ["ENOENT", "EACCES", "ENOTDIR"].contains(&code) {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Failed,
                &format!("Could not launch kubectl ({code}); no deployment write was attempted"),
                Some(current),
                Some(approval_id),
            ));
        }
        patch_command_error = true;
    }
    if !patch_command_error && !patch_result.timed_out && patch_result.exit_code == 0 {
        let rollout_budget = remaining(deadline).saturating_sub(reserve_inspection);
        if rollout_budget >= 1_000 {
            let _ = run_kubectl(
                runner,
                &input,
                &[
                    "rollout".into(),
                    "status".into(),
                    format!("deployment/{}", input.target.deployment),
                    format!("--timeout={rollout_budget}ms"),
                ],
                rollout_budget,
            );
        }
    }
    let readback_budget = INSPECTION_TIMEOUT_MS.min(remaining(deadline));
    if readback_budget < 1 {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Unknown,
            "Kubernetes write was attempted but read-after-write inspection timed out; inspect before retrying",
            None,
            Some(approval_id),
        ));
    }
    let after = match inspect(&input, readback_budget, runner) {
        Ok(state) => state,
        Err(_) => {
            return Ok(make_result(
                &input,
                KubernetesDeploymentOutcome::Unknown,
                "Kubernetes write was attempted but read-after-write inspection failed; inspect before retrying",
                None,
                Some(approval_id),
            ));
        }
    };
    if after.image == input.image && after.ready {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Deployed,
            "Read-after-write inspection confirms the selected digest is ready",
            Some(after),
            Some(approval_id),
        ));
    }
    if !patch_command_error
        && !patch_result.timed_out
        && patch_result.exit_code != 0
        && after.image == before.image
        && after.generation == before.generation
    {
        return Ok(make_result(
            &input,
            KubernetesDeploymentOutcome::Failed,
            "Kubernetes rejected the patch and read-after-write inspection confirms the prior state",
            Some(after),
            Some(approval_id),
        ));
    }
    Ok(make_result(
        &input,
        KubernetesDeploymentOutcome::Unknown,
        "Deployment state does not confirm the selected digest is ready; inspect before retrying",
        Some(after),
        Some(approval_id),
    ))
}

pub fn inspect_kubernetes_deployment_with_default_runner(
    options: &KubernetesDeploymentInspectionOptions,
) -> Result<KubernetesDeploymentState, String> {
    inspect_kubernetes_deployment(options, &SystemCapturedCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::fs;
    use std::sync::Mutex;
    use tempfile::tempdir;

    const PREVIOUS: &str = "registry.example.test/mobile/app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const CANDIDATE: &str = "registry.example.test/mobile/app@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn target() -> KubernetesDeploymentTarget {
        KubernetesDeploymentTarget {
            context: "staging".into(),
            namespace: "mobile".into(),
            deployment: "client-api".into(),
            container: "app".into(),
        }
    }

    fn deployment(image: &str, generation: u64, ready: bool) -> String {
        json!({
            "metadata": { "name": "client-api", "namespace": "mobile", "resourceVersion": (generation * 10).to_string(), "generation": generation },
            "spec": { "replicas": 1, "template": { "spec": { "containers": [
                { "name": "sidecar", "image": "sidecar:tag" },
                { "name": "app", "image": image, "env": [{ "name": "PASSWORD", "value": "must-not-leak" }] }
            ] } } },
            "status": {
                "observedGeneration": if ready { generation } else { generation - 1 },
                "updatedReplicas": if ready { 1 } else { 0 },
                "readyReplicas": if ready { 1 } else { 0 },
                "availableReplicas": if ready { 1 } else { 0 }
            }
        }).to_string()
    }

    struct FakeRunner {
        states: Mutex<VecDeque<String>>,
        calls: Mutex<Vec<CapturedCommandOptions>>,
        patch_exit: i32,
        patch_timed_out: bool,
    }

    impl FakeRunner {
        fn new(states: &[String]) -> Self {
            Self {
                states: Mutex::new(states.iter().cloned().collect()),
                calls: Mutex::new(Vec::new()),
                patch_exit: 0,
                patch_timed_out: false,
            }
        }
        fn with_patch_exit(states: &[String], patch_exit: i32) -> Self {
            Self {
                states: Mutex::new(states.iter().cloned().collect()),
                calls: Mutex::new(Vec::new()),
                patch_exit,
                patch_timed_out: false,
            }
        }
        fn with_patch_timeout(states: &[String]) -> Self {
            Self {
                states: Mutex::new(states.iter().cloned().collect()),
                calls: Mutex::new(Vec::new()),
                patch_exit: -1,
                patch_timed_out: true,
            }
        }
    }

    impl CapturedCommandRunner for FakeRunner {
        fn run(
            &self,
            options: &CapturedCommandOptions,
        ) -> Result<CapturedCommand, crate::command_output::CommandOutputError> {
            self.calls.lock().unwrap().push(options.clone());
            let is_get = options.args.iter().any(|arg| arg == "get");
            let is_patch = options.args.iter().any(|arg| arg == "patch");
            let stdout = if is_get {
                self.states.lock().unwrap().pop_front().unwrap_or_default()
            } else {
                String::new()
            };
            Ok(CapturedCommand {
                exit_code: if is_patch { self.patch_exit } else { 0 },
                stdout,
                stderr: String::new(),
                timed_out: is_patch && self.patch_timed_out,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        }
    }

    fn options(directory: &Path) -> KubernetesDeploymentOptions {
        KubernetesDeploymentOptions {
            kubeconfig_path: directory.join("config"),
            target: target(),
            image: CANDIDATE.into(),
            timeout_ms: Some(30_000),
        }
    }

    fn approve(
        request: &KubernetesDeploymentAuthorizationRequest,
        _: u64,
    ) -> Result<KubernetesDeploymentAuthorizationDecision, KubernetesDeploymentAuthorizationError>
    {
        Ok(KubernetesDeploymentAuthorizationDecision::Approved {
            candidate_sha256: request.candidate_sha256.clone(),
            approval_id: "approval-17".into(),
            approved_by: "release-manager".into(),
            approved_at: "2026-01-02T03:04:05.000Z".into(),
        })
    }

    fn fixture() -> (tempfile::TempDir, KubernetesDeploymentOptions) {
        let directory = tempdir().unwrap();
        fs::write(
            directory.path().join("config"),
            "apiVersion: v1\nkind: Config\n",
        )
        .unwrap();
        let options = options(directory.path());
        (directory, options)
    }

    #[test]
    fn inspect_selects_exact_container_without_returning_other_template_data() {
        let (_directory, options) = fixture();
        let runner = FakeRunner::new(&[deployment(PREVIOUS, 1, true)]);
        let inspection = KubernetesDeploymentInspectionOptions {
            kubeconfig_path: options.kubeconfig_path.clone(),
            target: options.target.clone(),
            timeout_ms: options.timeout_ms,
        };
        let state = inspect_kubernetes_deployment(&inspection, &runner).unwrap();
        assert_eq!(state.image, PREVIOUS);
        assert!(state.ready);
        assert!(!format!("{state:?}").contains("must-not-leak"));
        let call = runner.calls.lock().unwrap();
        assert_eq!(call[0].file, PathBuf::from("kubectl"));
        assert!(call[0].args.contains(&"--context=staging".into()));
        assert!(call[0].args.contains(&"--namespace=mobile".into()));
        assert_eq!(call[0].timeout_ms, 30_000);
    }

    #[test]
    fn deployment_authorizes_exact_digest_and_reads_back_ready_image() {
        let (_directory, options) = fixture();
        let runner = FakeRunner::new(&[
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
            deployment(CANDIDATE, 2, true),
        ]);
        let request_seen = Arc::new(Mutex::new(None));
        let request_seen_for_authorizer = Arc::clone(&request_seen);
        let authorizer = move |request: &KubernetesDeploymentAuthorizationRequest, timeout| {
            assert!(timeout > 0 && timeout <= AUTHORIZATION_TIMEOUT_MS);
            *request_seen_for_authorizer.lock().unwrap() = Some(request.clone());
            approve(request, timeout)
        };
        let result = deploy_kubernetes_image(&options, Arc::new(authorizer), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::Deployed);
        assert_eq!(result.state.as_ref().unwrap().image, CANDIDATE);
        assert_eq!(result.approval_id.as_deref(), Some("approval-17"));
        let request = request_seen.lock().unwrap().clone().unwrap();
        assert_eq!(request.artifact_digest, "b".repeat(64));
        assert_eq!(request.current_image, PREVIOUS);
        assert_eq!(request.candidate_sha256.len(), 64);
        let calls = runner.calls.lock().unwrap();
        let patch_call = calls
            .iter()
            .find(|call| call.args.iter().any(|arg| arg == "patch"))
            .unwrap();
        let patch_arg = patch_call
            .args
            .iter()
            .find(|arg| arg.starts_with("--patch="))
            .unwrap();
        let patch: Value = serde_json::from_str(patch_arg.trim_start_matches("--patch=")).unwrap();
        assert_eq!(patch["metadata"]["resourceVersion"], "10");
        assert_eq!(
            patch["spec"]["template"]["spec"]["containers"][0]["name"],
            "app"
        );
        assert_eq!(
            patch["spec"]["template"]["spec"]["containers"][0]["image"],
            CANDIDATE
        );
        assert!(
            calls
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "rollout"))
        );
        assert!(
            calls
                .iter()
                .all(|call| call.file.as_path() == Path::new("kubectl"))
        );
    }

    #[test]
    fn denial_and_changed_generation_never_write() {
        let (_directory, options) = fixture();
        let runner = FakeRunner::new(&[deployment(PREVIOUS, 1, true)]);
        let denied = |_: &KubernetesDeploymentAuthorizationRequest, _: u64| {
            Ok(KubernetesDeploymentAuthorizationDecision::Denied)
        };
        assert_eq!(
            deploy_kubernetes_image(&options, Arc::new(denied), &runner)
                .unwrap()
                .outcome,
            KubernetesDeploymentOutcome::Denied
        );
        assert!(
            !runner
                .calls
                .lock()
                .unwrap()
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "patch"))
        );

        let runner =
            FakeRunner::new(&[deployment(PREVIOUS, 1, true), deployment(PREVIOUS, 2, true)]);
        let result = deploy_kubernetes_image(&options, Arc::new(approve), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::Failed);
        assert!(result.summary.contains("changed after authorization"));
        assert!(
            !runner
                .calls
                .lock()
                .unwrap()
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "patch"))
        );
    }

    #[test]
    fn timed_out_write_with_prior_image_readback_is_unknown_without_retry() {
        let (_directory, options) = fixture();
        let states = [
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
        ];
        let runner = FakeRunner::with_patch_timeout(&states);
        let result = deploy_kubernetes_image(&options, Arc::new(approve), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::Unknown);
        assert!(result.summary.contains("inspect before retrying"));
        let calls = runner.calls.lock().unwrap();
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "patch"))
                .count(),
            1
        );
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "get"))
                .count(),
            3
        );
        assert!(
            !calls
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "rollout"))
        );
    }

    #[test]
    fn timed_out_write_with_candidate_ready_on_readback_is_deployed_without_retry() {
        let (_directory, options) = fixture();
        let states = [
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
            deployment(CANDIDATE, 2, true),
        ];
        let runner = FakeRunner::with_patch_timeout(&states);
        let result = deploy_kubernetes_image(&options, Arc::new(approve), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::Deployed);
        assert_eq!(result.state.as_ref().unwrap().image, CANDIDATE);
        let calls = runner.calls.lock().unwrap();
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "patch"))
                .count(),
            1
        );
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "get"))
                .count(),
            3
        );
        assert!(
            !calls
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "rollout"))
        );
    }

    #[test]
    fn already_current_ready_skips_authorization_and_write() {
        let (_directory, options) = fixture();
        let runner = FakeRunner::new(&[deployment(CANDIDATE, 1, true)]);
        let authorizer_calls = Arc::new(Mutex::new(0));
        let calls_for_authorizer = Arc::clone(&authorizer_calls);
        let authorizer = move |_: &KubernetesDeploymentAuthorizationRequest, _: u64| {
            *calls_for_authorizer.lock().unwrap() += 1;
            Err(KubernetesDeploymentAuthorizationError::Failed)
        };
        let result = deploy_kubernetes_image(&options, Arc::new(authorizer), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::AlreadyCurrent);
        assert_eq!(*authorizer_calls.lock().unwrap(), 0);
        let calls = runner.calls.lock().unwrap();
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "get"))
                .count(),
            1
        );
        assert_eq!(
            calls
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "patch"))
                .count(),
            0
        );
        assert!(
            !calls
                .iter()
                .any(|call| call.args.iter().any(|arg| arg == "rollout"))
        );
    }

    #[test]
    fn blocked_authorizer_times_out_without_patch_and_may_finish_later() {
        let (_directory, mut options) = fixture();
        options.timeout_ms = Some(1_000);
        let runner = Arc::new(FakeRunner::new(&[deployment(PREVIOUS, 1, true)]));
        let (started_sender, started_receiver) = mpsc::channel();
        let (release_sender, release_receiver) = mpsc::channel();
        let (finished_sender, finished_receiver) = mpsc::channel();
        let release_receiver = Mutex::new(release_receiver);
        let authorizer = Arc::new(
            move |_: &KubernetesDeploymentAuthorizationRequest, _: u64| {
                let _ = started_sender.send(());
                let _ = release_receiver.lock().unwrap().recv();
                let _ = finished_sender.send(());
                Err(KubernetesDeploymentAuthorizationError::Failed)
            },
        );
        let (result_sender, result_receiver) = mpsc::channel();
        let deployment_runner = Arc::clone(&runner);
        let deployment_thread = std::thread::spawn(move || {
            let result = deploy_kubernetes_image(&options, authorizer, &*deployment_runner);
            let _ = result_sender.send(result);
        });

        let started = started_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();
        let bounded_result = result_receiver.recv_timeout(Duration::from_secs(2)).ok();
        let _ = release_sender.send(());
        let callback_finished = finished_receiver
            .recv_timeout(Duration::from_secs(1))
            .is_ok();
        deployment_thread.join().unwrap();

        assert!(started, "authorization callback should have started");
        assert!(
            bounded_result.is_some(),
            "authorization timeout must return before the blocked callback finishes"
        );
        assert_eq!(
            bounded_result.unwrap().unwrap().outcome,
            KubernetesDeploymentOutcome::Failed
        );
        assert!(
            callback_finished,
            "the timed-out callback should be released and finish in this test"
        );
        assert_eq!(
            runner
                .calls
                .lock()
                .unwrap()
                .iter()
                .filter(|call| call.args.iter().any(|arg| arg == "patch"))
                .count(),
            0,
        );
    }
    #[test]
    fn invalid_digest_fails_before_command_execution() {
        let (_directory, mut options) = fixture();
        let runner = FakeRunner::new(&[]);
        options.image = "registry.example.test/mobile/app:latest".into();
        assert!(
            deploy_kubernetes_image(&options, Arc::new(approve), &runner)
                .unwrap_err()
                .contains("pinned to a lowercase SHA-256 digest")
        );
        assert!(runner.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn patch_rejection_is_failed_only_when_readback_proves_prior_state() {
        let (_directory, options) = fixture();
        let states = [
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
            deployment(PREVIOUS, 1, true),
        ];
        let runner = FakeRunner::with_patch_exit(&states, 1);
        let result = deploy_kubernetes_image(&options, Arc::new(approve), &runner).unwrap();
        assert_eq!(result.outcome, KubernetesDeploymentOutcome::Failed);
        assert!(result.summary.contains("rejected the patch"));
    }
}
