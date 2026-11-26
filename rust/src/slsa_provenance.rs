//! Creation and verification of source-bound SLSA v1 provenance statements.

use crate::command_output::{CommandOutput, CommandOutputOptions, CommandRunner};
use crate::git_repository::check_git_repository;
use crate::source_snapshot::working_tree_fingerprint;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use url::Url;

pub const SLSA_PROVENANCE_TYPE: &str = "https://slsa.dev/provenance/v1";
pub const IN_TOTO_STATEMENT_TYPE: &str = "https://in-toto.io/Statement/v1";
pub const DEFAULT_SLSA_PROVENANCE_TIMEOUT_MS: u64 = 300_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_BUNDLE_BYTES: usize = 16 * 1024 * 1024;
static BUILD_TIMESTAMP_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$")
        .expect("static timestamp pattern is valid")
});
static SECRET_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)(authorization|token|password|secret|credential|private[_-]?key|api[_-]?key|access[_-]?key|client[_-]?secret|bearer)(?:\s*[:=]\s*|\s+).*$").expect("static secret pattern is valid")
});
static USERINFO_PATTERN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)([a-z][a-z0-9+.-]*://)[^/@\s]+:[^/@\s]+@")
        .expect("static userinfo pattern is valid")
});
const MAX_GIT_OUTPUT_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct CreateSlsaProvenanceOptions {
    pub repository_path: PathBuf,
    pub artifact_paths: Vec<String>,
    pub source_uri: String,
    pub builder_id: String,
    pub build_type: String,
    pub external_parameters: Value,
    pub invocation_id: String,
    pub started_on: String,
    pub finished_on: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactDigest {
    pub path: String,
    pub sha256: String,
}
#[derive(Clone, Debug)]
pub struct CreateSlsaProvenanceResult {
    pub statement: Value,
    pub source_commit: String,
    pub source_fingerprint: String,
    pub artifact_digests: Vec<ArtifactDigest>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SlsaSignatureTrust {
    PublicKey {
        public_key_path: String,
        trusted_root_path: Option<String>,
    },
    Keyless {
        certificate_identity: String,
        oidc_issuer: String,
        trusted_root_path: Option<String>,
    },
}
#[derive(Clone, Debug)]
pub struct VerifySlsaProvenanceOptions {
    pub repository_path: PathBuf,
    pub artifact_path: String,
    pub bundle_path: String,
    pub source_uri: String,
    pub builder_id: String,
    pub build_type: String,
    pub external_parameters: Value,
    pub signature_trust: SlsaSignatureTrust,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerifySlsaProvenanceResult {
    pub passed: bool,
    pub outcome: String,
    pub signature_verified: bool,
    pub artifact_path: String,
    pub artifact_sha256: String,
    pub summary: String,
    pub diagnostics: Vec<String>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}
fn text(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.contains('\0') {
        Err(format!(
            "{label} is required and cannot contain NUL characters"
        ))
    } else {
        Ok(())
    }
}
fn timeout(value: Option<u64>) -> Result<u64, String> {
    let n = value.unwrap_or(DEFAULT_SLSA_PROVENANCE_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&n) {
        Err(format!(
            "Provenance verification timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ))
    } else {
        Ok(n)
    }
}
fn canonical_uri(value: &str, label: &str, allowed: &[&str]) -> Result<String, String> {
    text(value, label)?;
    let url = Url::parse(value).map_err(|_| format!("{label} must be an absolute URI"))?;
    if !allowed.contains(&url.scheme())
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(format!(
            "{label} must use an allowed scheme and contain no credentials, query, or fragment"
        ));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
fn source_uri(value: &str) -> Result<String, String> {
    canonical_uri(value, "Source URI", &["https", "ssh"])
}
fn https_uri(value: &str, label: &str) -> Result<String, String> {
    canonical_uri(value, label, &["https"])
}
fn normalize_object(value: &Value, label: &str) -> Result<Value, String> {
    if !value.is_object() {
        return Err(format!("{label} must be a plain JSON object"));
    }
    let bytes = serde_json::to_vec(value)
        .map_err(|_| format!("{label} must contain only JSON-compatible values"))?;
    if bytes.len() > 256 * 1024 {
        return Err(format!("{label} must serialize to at most 256 KiB"));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| format!("{label} must contain only JSON-compatible values"))
}
fn within(root: &Path, path: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}
fn contained(root: &Path, selected: &str, label: &str) -> Result<(PathBuf, String), String> {
    text(selected, &format!("{label} path"))?;
    if Path::new(selected).is_absolute()
        || selected.contains('\\')
        || Path::new(selected).components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{label} path must be repository-relative and cannot escape the repository"
        ));
    }
    let candidate = root.join(selected);
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("{label} is missing or unreadable: {selected}"))?;
    if !metadata.file_type().is_file() {
        return Err(format!(
            "{label} must be a regular file inside the repository"
        ));
    }
    let path = fs::canonicalize(candidate).map_err(|_| format!("{label} is unavailable"))?;
    if !within(root, &path) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    let relative = path
        .strip_prefix(root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    Ok((path, relative))
}
fn hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "File is unreadable")?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|_| "File is unreadable")?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
fn stable_hash(path: &Path) -> Result<String, String> {
    let before = fs::metadata(path).map_err(|_| "File is unreadable")?;
    let digest = hash(path)?;
    let second = hash(path)?;
    let after = fs::metadata(path).map_err(|_| "File is unreadable")?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || digest != second
    {
        return Err("File changed while calculating its SHA-256 digest".into());
    }
    Ok(digest)
}
fn source_commit(root: &Path, runner: &dyn CommandRunner) -> Result<String, String> {
    let output = runner
        .run(&CommandOutputOptions {
            file: "git".into(),
            args: vec![
                "-C".into(),
                root.to_string_lossy().into_owned(),
                "rev-parse".into(),
                "--verify".into(),
                "HEAD^{commit}".into(),
            ],
            cwd: root.to_owned(),
            timeout_ms: Some(30_000),
            tail_lines: Some(0),
            print_tail: false,
        })
        .map_err(|_| "Could not read source commit".to_owned())?;
    let output_directory = output
        .output_file
        .parent()
        .unwrap_or(&output.output_file)
        .to_owned();
    let read = (|| -> Result<String, String> {
        if output.exit_code != 0 || output.timed_out || output.launch_error_code.is_some() {
            return Err("Could not read source commit".into());
        }
        let meta = fs::metadata(&output.output_file).map_err(|_| "Could not read source commit")?;
        if meta.len() > MAX_GIT_OUTPUT_BYTES {
            return Err("Git source commit output exceeded limit".into());
        }
        let file =
            fs::File::open(&output.output_file).map_err(|_| "Could not read source commit")?;
        let mut value = String::new();
        file.take(MAX_GIT_OUTPUT_BYTES + 1)
            .read_to_string(&mut value)
            .map_err(|_| "Could not read source commit")?;
        if value.len() as u64 > MAX_GIT_OUTPUT_BYTES {
            return Err("Git source commit output exceeded limit".into());
        }
        Ok(value)
    })();
    let _ = fs::remove_dir_all(output_directory);
    let commit = read?.trim().to_ascii_lowercase();
    if !(commit.len() == 40 || commit.len() == 64)
        || !commit
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("Git returned an invalid source commit identifier".into());
    }
    Ok(commit)
}
fn validate_times(start: &str, finish: &str) -> Result<(), String> {
    let pattern = &*BUILD_TIMESTAMP_PATTERN;
    let parse = |s: &str| {
        chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .filter(|d| d.to_rfc3339().starts_with(&s[..19]))
    };
    if !pattern.is_match(start)
        || !pattern.is_match(finish)
        || parse(start).is_none()
        || parse(finish).is_none()
    {
        return Err("Build timestamps must be valid UTC RFC 3339 timestamps".into());
    }
    let a = chrono::DateTime::parse_from_rfc3339(start).unwrap();
    let b = chrono::DateTime::parse_from_rfc3339(finish).unwrap();
    if b < a {
        return Err("Build finish time must not precede its start time".into());
    }
    Ok(())
}
pub fn create_slsa_provenance(
    options: &CreateSlsaProvenanceOptions,
    runner: &dyn CommandRunner,
) -> Result<CreateSlsaProvenanceResult, String> {
    text(
        &options.repository_path.to_string_lossy(),
        "Repository path",
    )?;
    let root =
        fs::canonicalize(&options.repository_path).map_err(|_| "Repository path is unavailable")?;
    let source = source_uri(&options.source_uri)?;
    let builder = https_uri(&options.builder_id, "Builder ID")?;
    let build = https_uri(&options.build_type, "Build type")?;
    let invocation = options.invocation_id.trim();
    text(invocation, "Invocation ID")?;
    validate_times(&options.started_on, &options.finished_on)?;
    let params = normalize_object(&options.external_parameters, "External parameters")?;
    if options.artifact_paths.is_empty() {
        return Err("At least one artifact path is required".into());
    }
    let mut unique = std::collections::HashSet::new();
    if options.artifact_paths.iter().any(|p| !unique.insert(p)) {
        return Err("Artifact paths must be unique".into());
    }
    check_git_repository(&root, true).map_err(|reason| {
        format!("Cannot create provenance from a dirty or unavailable source tree: {reason}")
    })?;
    let initial = working_tree_fingerprint(&root)?;
    let commit = source_commit(&root, runner)?;
    let mut artifacts = Vec::new();
    for selected in &options.artifact_paths {
        let (path, relative) = contained(&root, selected, "Artifact")?;
        artifacts.push(ArtifactDigest {
            path: relative,
            sha256: stable_hash(&path)?,
        });
    }
    let final_fingerprint = working_tree_fingerprint(&root)?;
    if initial != final_fingerprint || source_commit(&root, runner)? != commit {
        return Err(
            "Source or artifact inputs changed while generating provenance; evidence was discarded"
                .into(),
        );
    }
    let subject: Vec<Value> = artifacts
        .iter()
        .map(|a| json!({"name":a.path,"digest":{"sha256":a.sha256}}))
        .collect();
    let statement = json!({"_type":IN_TOTO_STATEMENT_TYPE,"subject":subject,"predicateType":SLSA_PROVENANCE_TYPE,"predicate":{"buildDefinition":{"buildType":build,"externalParameters":params,"resolvedDependencies":[{"uri":format!("git+{source}@{commit}"),"digest":{"gitCommit":commit}}]},"runDetails":{"builder":{"id":builder},"metadata":{"invocationId":invocation,"startedOn":options.started_on,"finishedOn":options.finished_on}}}});
    Ok(CreateSlsaProvenanceResult {
        statement,
        source_commit: commit,
        source_fingerprint: final_fingerprint,
        artifact_digests: artifacts,
    })
}
fn decode64(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0u8;
    let mut padded = false;
    for byte in text.bytes() {
        if byte == b'=' {
            padded = true;
            continue;
        }
        if padded {
            return Err("Cosign bundle statement payload is not valid base64".into());
        }
        let n = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Cosign bundle statement payload is not valid base64".into()),
        };
        acc = (acc << 6) | u32::from(n);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    if text.len() % 4 != 0 || bits == 6 || acc != 0 {
        return Err("Cosign bundle statement payload is not valid base64".into());
    }
    Ok(out)
}
fn diagnostics(command: Option<&CommandOutput>) -> Vec<String> {
    let Some(command) = command else {
        return Vec::new();
    };
    let secrets = &*SECRET_PATTERN;
    let userinfo = &*USERINFO_PATTERN;
    command
        .tail
        .iter()
        .skip(command.tail.len().saturating_sub(20))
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
fn failure(
    outcome: &str,
    path: &str,
    digest: &str,
    signature: bool,
    summary: String,
    command: Option<&CommandOutput>,
) -> VerifySlsaProvenanceResult {
    VerifySlsaProvenanceResult {
        passed: false,
        outcome: outcome.into(),
        signature_verified: signature,
        artifact_path: path.into(),
        artifact_sha256: digest.into(),
        summary,
        diagnostics: diagnostics(command),
        output_file: command.map(|c| c.output_file.clone()),
        line_count: command.map(|c| c.line_count),
    }
}
fn trust_args(trust: &SlsaSignatureTrust, root: &Path) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    match trust {
        SlsaSignatureTrust::PublicKey {
            public_key_path,
            trusted_root_path,
        } => {
            text(public_key_path, "Public key path")?;
            let (key, _) = contained(root, public_key_path, "Public key")?;
            args.extend(["--key".into(), key.to_string_lossy().into_owned()]);
            if let Some(p) = trusted_root_path {
                text(p, "Trusted root path")?;
                let (path, _) = contained(root, p, "Trusted root")?;
                args.extend(["--trusted-root".into(), path.to_string_lossy().into_owned()]);
            }
        }
        SlsaSignatureTrust::Keyless {
            certificate_identity,
            oidc_issuer,
            trusted_root_path,
        } => {
            text(certificate_identity, "Certificate identity")?;
            text(oidc_issuer, "OIDC issuer")?;
            args.extend([
                "--certificate-identity".into(),
                certificate_identity.clone(),
                "--certificate-oidc-issuer".into(),
                oidc_issuer.clone(),
            ]);
            if let Some(p) = trusted_root_path {
                text(p, "Trusted root path")?;
                let (path, _) = contained(root, p, "Trusted root")?;
                args.extend(["--trusted-root".into(), path.to_string_lossy().into_owned()]);
            }
        }
    }
    Ok(args)
}
pub fn verify_slsa_provenance(
    options: &VerifySlsaProvenanceOptions,
    runner: &dyn CommandRunner,
) -> Result<VerifySlsaProvenanceResult, String> {
    let timeout_ms = timeout(options.timeout_ms)?;
    text(
        &options.repository_path.to_string_lossy(),
        "Repository path",
    )?;
    let root =
        fs::canonicalize(&options.repository_path).map_err(|_| "Repository path is unavailable")?;
    let (artifact, artifact_rel) = contained(&root, &options.artifact_path, "Artifact")?;
    let (bundle, _bundle_rel) = contained(&root, &options.bundle_path, "Provenance bundle")?;
    let source = source_uri(&options.source_uri)?;
    let builder = https_uri(&options.builder_id, "Expected builder ID")?;
    let build = https_uri(&options.build_type, "Expected build type")?;
    let params = normalize_object(&options.external_parameters, "Expected external parameters")?;
    let mut args = trust_args(&options.signature_trust, &root)?;
    check_git_repository(&root, true).map_err(|reason| {
        format!("Cannot verify provenance against a dirty or unavailable source tree: {reason}")
    })?;
    let initial = working_tree_fingerprint(&root)?;
    let commit = source_commit(&root, runner)?;
    let artifact_digest = stable_hash(&artifact)?;
    let bytes = match fs::metadata(&bundle) {
        Ok(meta) if meta.len() > MAX_BUNDLE_BYTES as u64 => {
            return Ok(failure(
                "provenance-invalid",
                &artifact_rel,
                &artifact_digest,
                false,
                "Cosign bundle exceeds the 16 MiB limit".into(),
                None,
            ));
        }
        Ok(_) => {
            let file = fs::File::open(&bundle).map_err(|_| "Cosign bundle is invalid")?;
            let mut data = Vec::new();
            file.take((MAX_BUNDLE_BYTES + 1) as u64)
                .read_to_end(&mut data)
                .map_err(|_| "Cosign bundle is invalid")?;
            if data.len() > MAX_BUNDLE_BYTES {
                return Ok(failure(
                    "provenance-invalid",
                    &artifact_rel,
                    &artifact_digest,
                    false,
                    "Cosign bundle exceeds the 16 MiB limit".into(),
                    None,
                ));
            }
            data
        }
        Err(_) => {
            return Ok(failure(
                "provenance-invalid",
                &artifact_rel,
                &artifact_digest,
                false,
                "Cosign bundle is invalid".into(),
                None,
            ));
        }
    };
    let bundle_digest = format!("{:x}", Sha256::digest(&bytes));
    let temp = tempfile::Builder::new()
        .prefix("metafac-slsa-")
        .tempdir()
        .map_err(|_| "Could not prepare provenance verifier")?;
    let verify_bundle = temp.path().join("attestation.bundle");
    fs::write(&verify_bundle, &bytes).map_err(|_| "Could not prepare provenance verifier")?;
    let mut command_args = vec![
        "verify-blob-attestation".into(),
        "--bundle".into(),
        verify_bundle.to_string_lossy().into_owned(),
        "--type".into(),
        "slsaprovenance1".into(),
        "--check-claims=true".into(),
    ];
    command_args.append(&mut args);
    command_args.push(artifact.to_string_lossy().into_owned());
    let command = match runner.run(&CommandOutputOptions {
        file: "cosign".into(),
        args: command_args,
        cwd: root.clone(),
        timeout_ms: Some(timeout_ms),
        tail_lines: Some(20),
        print_tail: false,
    }) {
        Ok(c) => c,
        Err(_) => {
            return Ok(failure(
                "signature-invalid",
                &artifact_rel,
                &artifact_digest,
                false,
                "Cosign verification could not run".into(),
                None,
            ));
        }
    };
    let post_digest = stable_hash(&artifact)?;
    let final_fingerprint = working_tree_fingerprint(&root)?;
    let commit_after = source_commit(&root, runner)?;
    let verified_bundle_digest = fs::metadata(&verify_bundle)
        .ok()
        .filter(|m| m.len() == bytes.len() as u64)
        .and_then(|_| stable_hash(&verify_bundle).ok());
    if artifact_digest != post_digest
        || verified_bundle_digest.as_deref() != Some(bundle_digest.as_str())
        || initial != final_fingerprint
        || commit != commit_after
    {
        return Ok(failure("source-changed",&artifact_rel,&artifact_digest,false,"Source, artifact, or signed bundle changed during provenance verification; evidence was discarded".into(),Some(&command)));
    }
    if command.timed_out || command.launch_error_code.is_some() || command.exit_code != 0 {
        let reason = if command.timed_out {
            format!(" (timed out after {timeout_ms} ms)")
        } else if let Some(code) = &command.launch_error_code {
            format!(" (launch error {code})")
        } else {
            format!(" (exit {})", command.exit_code)
        };
        return Ok(failure(
            "signature-invalid",
            &artifact_rel,
            &artifact_digest,
            false,
            format!("Cosign signature verification failed{reason}"),
            Some(&command),
        ));
    }
    let parsed: Result<Value, String> = (|| {
        let envelope: Value =
            serde_json::from_slice(&bytes).map_err(|_| "Cosign bundle must be valid JSON")?;
        if !envelope.is_object() {
            return Err("Cosign bundle must be a JSON object".into());
        }
        let dsse = envelope
            .get("dsseEnvelope")
            .and_then(Value::as_object)
            .ok_or("Cosign bundle has no DSSE envelope")?;
        if dsse.get("payloadType").and_then(Value::as_str) != Some("application/vnd.in-toto+json") {
            return Err("Cosign bundle does not contain an in-toto statement payload".into());
        }
        let encoded = dsse
            .get("payload")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or("Cosign bundle does not contain an in-toto statement payload")?;
        let payload = decode64(encoded)?;
        if payload.is_empty() || payload.len() > MAX_BUNDLE_BYTES {
            return Err("Cosign bundle statement payload is empty or too large".into());
        }
        serde_json::from_slice(&payload)
            .map_err(|_| "Cosign bundle statement payload is not valid JSON".into())
    })();
    let statement = match parsed {
        Ok(s) => s,
        Err(e) => {
            return Ok(failure(
                "provenance-invalid",
                &artifact_rel,
                &artifact_digest,
                true,
                e,
                Some(&command),
            ));
        }
    };
    let pred = statement.get("predicate");
    let definition = pred.and_then(|p| p.get("buildDefinition"));
    let details = pred.and_then(|p| p.get("runDetails"));
    let valid = statement.get("_type").and_then(Value::as_str) == Some(IN_TOTO_STATEMENT_TYPE)
        && statement.get("predicateType").and_then(Value::as_str) == Some(SLSA_PROVENANCE_TYPE)
        && statement.get("subject").is_some_and(Value::is_array)
        && definition.is_some_and(Value::is_object)
        && definition
            .and_then(|d| d.get("resolvedDependencies"))
            .is_some_and(Value::is_array)
        && details.is_some_and(Value::is_object)
        && details
            .and_then(|d| d.get("builder"))
            .is_some_and(Value::is_object)
        && details
            .and_then(|d| d.get("metadata"))
            .is_some_and(Value::is_object);
    if !valid {
        return Ok(failure(
            "provenance-invalid",
            &artifact_rel,
            &artifact_digest,
            true,
            "Signed payload is not an SLSA v1 in-toto statement".into(),
            Some(&command),
        ));
    }
    let subject = statement["subject"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s.get("name").and_then(Value::as_str) == Some(&artifact_rel));
    if subject
        .and_then(|s| s.pointer("/digest/sha256"))
        .and_then(Value::as_str)
        != Some(&artifact_digest)
    {
        return Ok(failure(
            "artifact-mismatch",
            &artifact_rel,
            &artifact_digest,
            true,
            "Signed provenance subject does not bind the selected artifact digest and path".into(),
            Some(&command),
        ));
    }
    if statement
        .pointer("/predicate/runDetails/builder/id")
        .and_then(Value::as_str)
        != Some(&builder)
    {
        return Ok(failure(
            "builder-mismatch",
            &artifact_rel,
            &artifact_digest,
            true,
            "Signed provenance builder ID does not match the expected builder".into(),
            Some(&command),
        ));
    }
    if definition.unwrap().get("buildType").and_then(Value::as_str) != Some(&build) {
        return Ok(failure(
            "build-type-mismatch",
            &artifact_rel,
            &artifact_digest,
            true,
            "Signed provenance build type does not match the expected build type".into(),
            Some(&command),
        ));
    }
    if definition.unwrap().get("externalParameters") != Some(&params) {
        return Ok(failure(
            "parameters-mismatch",
            &artifact_rel,
            &artifact_digest,
            true,
            "Signed provenance external parameters do not match the expected build parameters"
                .into(),
            Some(&command),
        ));
    }
    let expected_source = format!("git+{source}@{commit}");
    let source_ok = definition.unwrap()["resolvedDependencies"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| {
            d.get("uri").and_then(Value::as_str) == Some(&expected_source)
                && d.pointer("/digest/gitCommit").and_then(Value::as_str) == Some(&commit)
        });
    if !source_ok {
        return Ok(failure("source-mismatch",&artifact_rel,&artifact_digest,true,"Signed provenance source repository or commit does not match the current clean checkout".into(),Some(&command)));
    }
    Ok(VerifySlsaProvenanceResult{passed:true,outcome:"verified".into(),signature_verified:true,artifact_path:artifact_rel,artifact_sha256:artifact_digest,summary:"Cosign signature, trusted signer, artifact subject, SLSA builder, source, build type, and external parameters verified".into(),diagnostics:diagnostics(Some(&command)),output_file:Some(command.output_file),line_count:Some(command.line_count)})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::SystemCommandRunner;
    use std::process::Command;

    fn repository() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join(".gitignore"), "attestation.bundle\n").unwrap();
        fs::write(root.path().join("app.apk"), b"apk").unwrap();
        for args in [
            vec!["init"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test"],
            vec!["add", "."],
            vec!["commit", "-m", "fixture"],
        ] {
            let mut c = Command::new("git");
            c.arg("-C").arg(root.path()).args(args);
            assert!(c.status().unwrap().success());
        }
        root
    }
    fn create_options(root: &Path) -> CreateSlsaProvenanceOptions {
        CreateSlsaProvenanceOptions {
            repository_path: root.into(),
            artifact_paths: vec!["app.apk".into()],
            source_uri: "https://github.com/example/app".into(),
            builder_id: "https://ci.example/builders/release".into(),
            build_type: "https://ci.example/buildtypes/app/v1".into(),
            external_parameters: json!({"task":"assemble"}),
            invocation_id: "run-1".into(),
            started_on: "2025-01-01T10:00:00Z".into(),
            finished_on: "2025-01-01T10:01:00Z".into(),
        }
    }
    fn encode64(data: &[u8]) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for c in data.chunks(3) {
            let n = (u32::from(c[0]) << 16)
                | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
                | u32::from(*c.get(2).unwrap_or(&0));
            out.push(A[((n >> 18) & 63) as usize] as char);
            out.push(A[((n >> 12) & 63) as usize] as char);
            out.push(if c.len() > 1 {
                A[((n >> 6) & 63) as usize] as char
            } else {
                '='
            });
            out.push(if c.len() > 2 {
                A[(n & 63) as usize] as char
            } else {
                '='
            });
        }
        out
    }
    fn cosign_runner() -> impl CommandRunner {
        move |options: &CommandOutputOptions| {
            if options.file.as_path() == Path::new("git") {
                return SystemCommandRunner.run(options);
            }
            Ok(CommandOutput {
                exit_code: 0,
                output_file: PathBuf::from("/tmp/cosign.log"),
                line_count: 1,
                tail: vec!["verified".into()],
                timed_out: false,
                launch_error_code: None,
            })
        }
    }
    fn bundle(root: &Path, statement: &Value) -> String {
        let path = root.join("attestation.bundle");
        let payload = serde_json::to_vec(statement).unwrap();
        fs::write(&path,serde_json::to_vec(&json!({"dsseEnvelope":{"payloadType":"application/vnd.in-toto+json","payload":encode64(&payload),"signatures":[{"sig":"sig"}]}})).unwrap()).unwrap();
        path.strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }
    fn verify_options(root: &Path, bundle_path: String) -> VerifySlsaProvenanceOptions {
        VerifySlsaProvenanceOptions {
            repository_path: root.into(),
            artifact_path: "app.apk".into(),
            bundle_path,
            source_uri: "https://github.com/example/app".into(),
            builder_id: "https://ci.example/builders/release".into(),
            build_type: "https://ci.example/buildtypes/app/v1".into(),
            external_parameters: json!({"task":"assemble"}),
            signature_trust: SlsaSignatureTrust::Keyless {
                certificate_identity: "https://ci.example/workflow".into(),
                oidc_issuer: "https://token.example".into(),
                trusted_root_path: None,
            },
            timeout_ms: None,
        }
    }
    #[test]
    fn creates_clean_source_and_digest_bound_statement_and_rejects_invalid_build_input() {
        let root = repository();
        let result =
            create_slsa_provenance(&create_options(root.path()), &SystemCommandRunner).unwrap();
        assert_eq!(result.statement["_type"], IN_TOTO_STATEMENT_TYPE);
        assert_eq!(result.statement["subject"][0]["name"], "app.apk");
        assert_eq!(result.artifact_digests[0].sha256.len(), 64);
        let mut bad = create_options(root.path());
        bad.finished_on = "2025-01-01T09:00:00Z".into();
        assert!(
            create_slsa_provenance(&bad, &SystemCommandRunner)
                .unwrap_err()
                .contains("must not precede")
        );
        bad = create_options(root.path());
        bad.external_parameters = Value::Array(vec![]);
        assert!(
            create_slsa_provenance(&bad, &SystemCommandRunner)
                .unwrap_err()
                .contains("plain JSON object")
        );
    }
    #[test]
    fn verifies_exact_trust_claims_and_classifies_signed_report_mismatches() {
        let root = repository();
        let created =
            create_slsa_provenance(&create_options(root.path()), &SystemCommandRunner).unwrap();
        let path = bundle(root.path(), &created.statement);
        let runner = cosign_runner();
        let verified =
            verify_slsa_provenance(&verify_options(root.path(), path.clone()), &runner).unwrap();
        assert_eq!(verified.outcome, "verified");
        assert!(verified.signature_verified);
        for (field, expected) in [
            ("builder_id", "builder-mismatch"),
            ("build_type", "build-type-mismatch"),
            ("source_uri", "source-mismatch"),
        ] {
            let mut opts = verify_options(root.path(), path.clone());
            match field {
                "builder_id" => opts.builder_id = "https://ci.example/other".into(),
                "build_type" => opts.build_type = "https://ci.example/other".into(),
                _ => opts.source_uri = "https://github.com/example/other".into(),
            }
            assert_eq!(
                verify_slsa_provenance(&opts, &runner).unwrap().outcome,
                expected
            );
        }
        let mut opts = verify_options(root.path(), path);
        opts.external_parameters = json!({"task":"other"});
        assert_eq!(
            verify_slsa_provenance(&opts, &runner).unwrap().outcome,
            "parameters-mismatch"
        );
        let mut wrong = created.statement.clone();
        wrong["subject"][0]["digest"]["sha256"] = Value::String("0".repeat(64));
        let path = bundle(root.path(), &wrong);
        assert_eq!(
            verify_slsa_provenance(&verify_options(root.path(), path), &runner)
                .unwrap()
                .outcome,
            "artifact-mismatch"
        );
    }
    #[test]
    fn invalid_signature_and_malformed_report_fail_with_distinct_classifications() {
        let root = repository();
        let created =
            create_slsa_provenance(&create_options(root.path()), &SystemCommandRunner).unwrap();
        let path = bundle(root.path(), &created.statement);
        let opts = verify_options(root.path(), path.clone());
        let bad = |options: &CommandOutputOptions| {
            if options.file.as_path() == Path::new("git") {
                SystemCommandRunner.run(options)
            } else {
                Ok(CommandOutput {
                    exit_code: 1,
                    output_file: "/tmp/cosign.log".into(),
                    line_count: 0,
                    tail: vec![],
                    timed_out: false,
                    launch_error_code: None,
                })
            }
        };
        assert_eq!(
            verify_slsa_provenance(&opts, &bad).unwrap().outcome,
            "signature-invalid"
        );
        fs::write(root.path().join(&path), b"not json").unwrap();
        assert_eq!(
            verify_slsa_provenance(&opts, &cosign_runner())
                .unwrap()
                .outcome,
            "provenance-invalid"
        );
    }
    #[test]
    fn failure_diagnostics_keep_twenty_capped_lines_and_scrub_credentials() {
        let mut tail = (0..20).map(|i| format!("line-{i}")).collect::<Vec<_>>();
        tail.push("Authorization: Bearer sensitive-token".into());
        tail.push(format!("diagnostic {}", "x".repeat(600)));
        tail.push("token=credential-value".into());
        let command = CommandOutput {
            exit_code: 1,
            output_file: PathBuf::from("/tmp/cosign.log"),
            line_count: 23,
            tail,
            timed_out: false,
            launch_error_code: None,
        };
        let result = failure(
            "signature-invalid",
            "app.apk",
            &"a".repeat(64),
            false,
            "signature failed".into(),
            Some(&command),
        );
        assert_eq!(result.outcome, "signature-invalid");
        assert!(!result.signature_verified);
        assert_eq!(result.diagnostics[0], "line-3");
        assert_eq!(result.diagnostics.len(), 20);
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
        assert_eq!(result.line_count, Some(23));
        assert_eq!(result.output_file, Some(PathBuf::from("/tmp/cosign.log")));
    }
}
