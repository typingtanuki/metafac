//! Private, atomic persistence and history queries for workflow runs.
//!
//! Integration mapping: translate the caller's workflow context into [`PersistedWorkflowRun`].
//! Preserve `id`, `workflowName`, `startedAt`, optional `finishedAt`, `status`, optional
//! `error`, `steps`, optional `workflowDefinitionFingerprint`, and optional
//! `persistenceFailurePolicy`; convert each step to JSON with `name`, positive `attempt`,
//! `status`, `startedAt`, optional `finishedAt`, `error`, and `failureKind`. Convert metadata
//! to a JSON object. `sanitize_record` applies the TypeScript run-store allowlist and strips
//! secrets; it intentionally accepts no runner/context types.

use serde_json::{Map, Value};
use std::fs::{self};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tempfile::NamedTempFile;

static RUN_STORE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

const MAX_RUN_RECORDS: usize = 100;
const MAX_ERROR_LENGTH: usize = 500;
const FAILURE_KINDS: &[&str] = &[
    "test-failure",
    "tool-not-found",
    "timeout",
    "malformed-output",
    "authorization-denied",
];
const VALIDATION_TOOLS: &[&str] = &[
    "tsc",
    "javac",
    "gradle",
    "eslint",
    "biome",
    "ktlint",
    "prettier",
    "jest",
    "node",
    "junit",
    "osv-scanner",
    "docker",
    "podman",
    "lighthouse",
];
const VALIDATION_CHECKS: &[&str] = &[
    "compile",
    "lint",
    "tests",
    "security",
    "container",
    "lighthouse",
];
const METADATA_KEYS: &[&str] = &[
    "beadsEnabled",
    "beadId",
    "beadClosed",
    "commitId",
    "findingBeadIds",
    "reviewApproved",
    "reviewRetries",
    "taskTrackerClosed",
    "taskTrackerId",
    "taskTrackerProvider",
    "qualityReviewSourceFingerprint",
    "requestReviewSourceFingerprint",
    "validatedSourceFingerprint",
];

/// Data-transfer shape shared with the TypeScript run-store, independent of a workflow runner.
#[derive(Clone, Debug, PartialEq)]
pub struct PersistedWorkflowRun {
    pub id: String,
    pub workflow_name: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub steps: Vec<Value>,
    pub metadata: Map<String, Value>,
    pub workflow_definition_fingerprint: Option<String>,
    pub persistence_failure_policy: Option<String>,
}

impl PersistedWorkflowRun {
    /// Convert to the established on-disk camelCase representation.
    pub fn to_value(&self) -> Value {
        let mut value = Map::new();
        value.insert("id".into(), Value::String(self.id.clone()));
        value.insert(
            "workflowName".into(),
            Value::String(self.workflow_name.clone()),
        );
        value.insert("startedAt".into(), Value::String(self.started_at.clone()));
        if let Some(finished_at) = &self.finished_at {
            value.insert("finishedAt".into(), Value::String(finished_at.clone()));
        }
        value.insert("status".into(), Value::String(self.status.clone()));
        if let Some(error) = &self.error {
            value.insert("error".into(), Value::String(error.clone()));
        }
        value.insert("steps".into(), Value::Array(self.steps.clone()));
        value.insert("metadata".into(), Value::Object(self.metadata.clone()));
        if let Some(fingerprint) = &self.workflow_definition_fingerprint {
            value.insert(
                "workflowDefinitionFingerprint".into(),
                Value::String(fingerprint.clone()),
            );
        }
        if let Some(policy) = &self.persistence_failure_policy {
            value.insert(
                "persistenceFailurePolicy".into(),
                Value::String(policy.clone()),
            );
        }
        Value::Object(value)
    }
}

/// Whether a failed checkpoint should be logged and ignored or returned to its caller.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PersistenceFailurePolicy {
    BestEffort,
    Required,
}

/// Result of looking up one UUID-addressed run record.
/// The run value stays inline to avoid allocating on the common read path.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq)]
pub enum WorkflowRunLookup {
    Found(PersistedWorkflowRun),
    Missing,
    Corrupt,
}

fn runs_directory() -> PathBuf {
    std::env::var_os("SOFTWARE_FACTORY_RUNS_DIR")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            let home = if cfg!(windows) {
                std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
            } else {
                std::env::var_os("HOME")
            };
            home.map(|home| PathBuf::from(home).join(".software-factory/runs"))
        })
        .unwrap_or_else(|| PathBuf::from(".software-factory/runs"))
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && [8, 13, 18, 23].iter().all(|&index| bytes[index] == b'-')
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| [8, 13, 18, 23].contains(&index) || byte.is_ascii_hexdigit())
}

fn valid_timestamp(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 24
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'.'
        || bytes[23] != b'Z'
        || ![0..4, 5..7, 8..10, 11..13, 14..16, 17..19, 20..23]
            .iter()
            .all(|range| bytes[range.clone()].iter().all(u8::is_ascii_digit))
    {
        return false;
    }
    let number = |range: std::ops::Range<usize>| -> u32 {
        std::str::from_utf8(&bytes[range]).unwrap().parse().unwrap()
    };
    let year = number(0..4);
    let month = number(5..7);
    let day = number(8..10);
    let hour = number(11..13);
    let minute = number(14..16);
    let second = number(17..19);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    day >= 1 && day <= days && hour < 24 && minute < 60 && second < 60
}

fn fingerprint_valid(value: &str) -> bool {
    let Some((left, right)) = value.split_once(':') else {
        return false;
    };
    [40, 64].contains(&left.len())
        && left.len() == right.len()
        && left
            .bytes()
            .chain(right.bytes())
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

static BEARER_SECRET: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)\bBearer\s+\S+").expect("valid credential regex"));
static CLOUD_KEY: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b").expect("valid credential regex")
});
static ASSIGNED_SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
        r#"(?i)((?:api[_ -]?key|password|secret|token)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)"#,
    )
    .expect("valid credential regex")
});

/// Redact common credentials and home-directory paths, then cap persisted diagnostic text.
pub fn sanitize_error(message: &str) -> String {
    let mut text = message.to_owned();
    for variable in ["HOME", "USERPROFILE"] {
        if let Some(home) = std::env::var_os(variable) {
            let home = home.to_string_lossy();
            if !home.is_empty() {
                text = text.replace(home.as_ref(), "~");
            }
        }
    }
    text = BEARER_SECRET
        .replace_all(&text, "Bearer [REDACTED]")
        .into_owned();
    text = CLOUD_KEY.replace_all(&text, "[REDACTED]").into_owned();
    text = ASSIGNED_SECRET
        .replace_all(&text, "$1[REDACTED]")
        .into_owned();
    let mut boundary = text.len().min(MAX_ERROR_LENGTH);
    while !text.is_char_boundary(boundary) {
        boundary -= 1;
    }
    text.truncate(boundary);
    text
}

fn safe_metadata(metadata: &Value) -> Map<String, Value> {
    let Some(source) = metadata.as_object() else {
        return Map::new();
    };
    let mut safe = Map::new();
    for key in METADATA_KEYS {
        let Some(value) = source.get(*key) else {
            continue;
        };
        let acceptable = value.as_bool().is_some()
            || value.as_f64().is_some_and(f64::is_finite)
            || value
                .as_str()
                .is_some_and(|text| text.chars().count() < 500);
        if *key == "findingBeadIds" {
            if let Some(items) = value.as_array() {
                let ids: Vec<Value> = items
                    .iter()
                    .filter(|item| item.as_str().is_some())
                    .take(100)
                    .cloned()
                    .collect();
                if ids.len() == items.len() {
                    safe.insert((*key).into(), Value::Array(ids));
                }
            }
        } else if acceptable {
            safe.insert((*key).into(), value.clone());
        }
    }
    for role in ["developer", "reviewer"] {
        let key = format!("piModel:{role}");
        if let Some(model) = source
            .get(&key)
            .and_then(Value::as_object)
            .and_then(|selection| selection.get("model"))
            .and_then(Value::as_object)
        {
            if let (Some(provider), Some(id)) = (
                model.get("provider").and_then(Value::as_str),
                model.get("id").and_then(Value::as_str),
            ) {
                if provider.len() < 200 && id.len() < 200 {
                    safe.insert(key, Value::String(format!("{provider}/{id}")));
                }
            }
        }
    }
    if let Some(evidence) = safe_validation_evidence(source.get("projectValidationEvidence")) {
        safe.insert("projectValidationEvidence".into(), Value::Array(evidence));
    }
    if let Some(outcomes) = safe_review_outcomes(source.get("reviewOutcomes")) {
        safe.insert("reviewOutcomes".into(), Value::Array(outcomes));
    }
    safe
}

fn safe_validation_evidence(value: Option<&Value>) -> Option<Vec<Value>> {
    let entries = value?.as_array()?;
    Some(entries.iter().rev().take(100).rev().filter_map(|entry| {
        let evidence = entry.as_object()?;
        let attempt = evidence.get("attempt")?.as_u64()?;
        let fingerprint = evidence.get("sourceFingerprint")?.as_str()?;
        let stable = evidence.get("sourceStable")?.as_bool()?;
        if attempt == 0 || !fingerprint_valid(fingerprint) { return None; }
        let mut result = Map::new();
        result.insert("attempt".into(), Value::from(attempt));
        result.insert("sourceFingerprint".into(), Value::String(fingerprint.into()));
        result.insert("sourceStable".into(), Value::Bool(stable));
        if evidence.get("scope").and_then(Value::as_str) == Some("repository") {
            result.insert("scope".into(), Value::String("repository".into()));
        }
        let checks: Vec<Value> = evidence.get("checks").and_then(Value::as_array).into_iter().flatten().take(10).filter_map(|check| {
            let check = check.as_object()?;
            let tool = check.get("tool")?.as_str()?;
            let passed = check.get("passed")?.as_bool()?;
            let summary = check.get("summary")?.as_str()?;
            if !VALIDATION_TOOLS.contains(&tool) { return None; }
            Some(serde_json::json!({"tool":tool,"passed":passed,"summary":sanitize_error(summary)}))
        }).collect();
        let checks_run: Vec<Value> = evidence.get("checksRun").and_then(Value::as_array).into_iter().flatten().take(20)
            .filter(|check| check.as_str().is_some_and(|check| VALIDATION_CHECKS.contains(&check))).cloned().collect();
        let outcome = evidence.get("outcome").and_then(Value::as_str)
            .filter(|outcome| ["incomplete", "no-checks", "checks-run"].contains(outcome))
            .unwrap_or(if checks_run.is_empty() && checks.is_empty() { "no-checks" } else { "checks-run" });
        result.insert("outcome".into(), Value::String(outcome.into()));
        result.insert("checksRun".into(), Value::Array(checks_run));
        let policy = evidence.get("policy").and_then(Value::as_object);
        let required: Vec<Value> = policy.and_then(|policy| policy.get("requiredChecks")).and_then(Value::as_array).into_iter().flatten()
            .filter(|check| check.as_str().is_some_and(|check| VALIDATION_CHECKS.contains(&check))).cloned().collect();
        let mut safe_policy = Map::new();
        safe_policy.insert("requiredChecks".into(), Value::Array(required));
        if let Some(minimum) = policy.and_then(|policy| policy.get("minimumChecks")).and_then(Value::as_u64).filter(|minimum| *minimum > 0) {
            safe_policy.insert("minimumChecks".into(), Value::from(minimum));
        }
        result.insert("policy".into(), Value::Object(safe_policy));
        result.insert("checks".into(), Value::Array(checks));
        if let Some(items) = evidence.get("checkEvidence").and_then(Value::as_array) {
            let safe_items: Vec<Value> = items.iter().take(20).filter_map(|item| {
                let item = item.as_object()?;
                let check = item.get("check")?.as_str()?;
                let status = item.get("status")?.as_str()?;
                let source = item.get("sourceFingerprint")?.as_str()?;
                let scope = item.get("scope")?.as_str()?;
                let summary = item.get("summary")?.as_str()?;
                let tool = item.get("tool").and_then(Value::as_str);
                if !VALIDATION_CHECKS.contains(&check)
                    || !["passed", "failed", "not-run", "not-configured"].contains(&status)
                    || source != fingerprint || scope.chars().count() > 200
                    || tool.is_some_and(|tool| !VALIDATION_TOOLS.contains(&tool))
                { return None; }
                let mut safe = serde_json::json!({"check":check,"status":status,"sourceFingerprint":source,"scope":scope,"summary":sanitize_error(summary)});
                if let Some(tool) = tool { safe["tool"] = Value::String(tool.into()); }
                Some(safe)
            }).collect();
            result.insert("checkEvidence".into(), Value::Array(safe_items));
        }
        Some(Value::Object(result))
    }).collect())
}

fn safe_review_outcomes(value: Option<&Value>) -> Option<Vec<Value>> {
    let entries = value?.as_array()?;
    Some(entries.iter().rev().take(20).rev().filter_map(|entry| {
        let outcome = entry.as_object()?;
        let scope = outcome.get("scope")?.as_str()?;
        let decision = outcome.get("decision")?.as_str()?;
        let attempt = outcome.get("attempt")?.as_u64()?;
        let fingerprint = outcome.get("sourceFingerprint")?.as_str()?;
        let stable = outcome.get("sourceStable")?.as_bool()?;
        let summary = outcome.get("summary")?.as_str()?;
        if !["quality", "request"].contains(&scope) || !["approved", "changes-required"].contains(&decision)
            || attempt == 0 || !fingerprint_valid(fingerprint) { return None; }
        Some(serde_json::json!({"scope":scope,"attempt":attempt,"decision":decision,"sourceFingerprint":fingerprint,"sourceStable":stable,"summary":sanitize_error(summary)}))
    }).collect())
}

fn sanitized_record(value: &Value) -> Result<Value, String> {
    let mut record = value
        .as_object()
        .cloned()
        .ok_or_else(|| "run record must be a JSON object".to_owned())?;
    if let Some(id) = record.get("id").and_then(Value::as_str) {
        record.insert("id".into(), Value::String(id.to_ascii_lowercase()));
    }
    if let Some(error) = record.get("error").and_then(Value::as_str) {
        record.insert("error".into(), Value::String(sanitize_error(error)));
    }
    let steps = record
        .get_mut("steps")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "run steps must be an array".to_owned())?;
    for step in steps {
        if let Some(error) = step.get("error").and_then(Value::as_str).map(str::to_owned) {
            step["error"] = Value::String(sanitize_error(&error));
        }
    }
    let metadata = record.get("metadata").cloned().unwrap_or(Value::Null);
    if record.get("workflowDefinitionFingerprint").is_none() {
        if let Some(fingerprint) = metadata.get("workflowDefinitionFingerprint") {
            record.insert("workflowDefinitionFingerprint".into(), fingerprint.clone());
        }
    }
    record.insert("metadata".into(), Value::Object(safe_metadata(&metadata)));
    let result = Value::Object(record);
    validate_record(&result)?;
    Ok(result)
}

fn validate_record(value: &Value) -> Result<(), String> {
    let record = value
        .as_object()
        .ok_or_else(|| "run record must be an object".to_owned())?;
    let string = |key: &str| record.get(key).and_then(Value::as_str);
    let id = string("id").ok_or_else(|| "run id is required".to_owned())?;
    if !is_uuid(id) {
        return Err("run id must be a UUID".into());
    }
    let name = string("workflowName").ok_or_else(|| "workflowName is required".to_owned())?;
    if name.trim().is_empty() {
        return Err("workflowName must not be empty".into());
    }
    let started = string("startedAt").ok_or_else(|| "startedAt is required".to_owned())?;
    if !valid_timestamp(started) {
        return Err("startedAt must be a canonical UTC timestamp".into());
    }
    if record.contains_key("finishedAt") {
        let finished = string("finishedAt")
            .ok_or_else(|| "finishedAt must be a timestamp string".to_owned())?;
        if !valid_timestamp(finished) || finished < started {
            return Err("finishedAt must be valid and not earlier than startedAt".into());
        }
    }
    if !["running", "succeeded", "failed", "cancelled"].contains(&string("status").unwrap_or("")) {
        return Err("status is invalid".into());
    }
    if record.get("error").is_some_and(|value| !value.is_string()) {
        return Err("error must be a string".into());
    }
    let steps = record
        .get("steps")
        .and_then(Value::as_array)
        .ok_or_else(|| "steps must be an array".to_owned())?;
    for step in steps {
        let step = step
            .as_object()
            .ok_or_else(|| "each step must be an object".to_owned())?;
        let step_string = |key: &str| step.get(key).and_then(Value::as_str);
        if step_string("name").is_none_or(|name| name.trim().is_empty())
            || step
                .get("attempt")
                .and_then(Value::as_u64)
                .is_none_or(|attempt| attempt == 0)
            || !["running", "succeeded", "skipped", "failed", "cancelled"]
                .contains(&step_string("status").unwrap_or(""))
            || step_string("startedAt").is_none_or(|timestamp| !valid_timestamp(timestamp))
        {
            return Err("step fields are invalid".into());
        }
        if step.contains_key("finishedAt") {
            let finished = step_string("finishedAt")
                .ok_or_else(|| "step finishedAt must be a timestamp string".to_owned())?;
            if !valid_timestamp(finished) || finished < step_string("startedAt").unwrap() {
                return Err("step finishedAt is invalid".into());
            }
        }
        if step.get("error").is_some_and(|value| !value.is_string()) {
            return Err("step error must be a string".into());
        }
        if step_string("failureKind").is_some_and(|kind| !FAILURE_KINDS.contains(&kind)) {
            return Err("step failureKind is invalid".into());
        }
    }
    if !record.get("metadata").is_some_and(Value::is_object) {
        return Err("metadata must be an object".into());
    }
    if record.contains_key("workflowDefinitionFingerprint") {
        let fingerprint = string("workflowDefinitionFingerprint")
            .ok_or_else(|| "workflow definition fingerprint must be a string".to_owned())?;
        if fingerprint.len() != 64
            || !fingerprint
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err("workflow definition fingerprint is invalid".into());
        }
    }
    if record.contains_key("persistenceFailurePolicy") {
        let policy = string("persistenceFailurePolicy")
            .ok_or_else(|| "persistence failure policy must be a string".to_owned())?;
        if !["best-effort", "required"].contains(&policy) {
            return Err("persistence failure policy is invalid".into());
        }
    }
    Ok(())
}

// Writes are atomic per record; this mutex keeps in-process retention decisions consistent.

fn create_private_directory(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn prune_old_runs(directory: &Path) -> io::Result<()> {
    let mut records = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }
        let metadata = match entry.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => continue,
        };
        records.push((
            metadata
                .modified()
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH),
            path,
        ));
    }
    if records.len() > MAX_RUN_RECORDS {
        let remove_count = records.len() - MAX_RUN_RECORDS;
        records.sort_by_key(|(modified, path)| (*modified, path.clone()));
        for (_, path) in records.into_iter().take(remove_count) {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

/// Atomically persist a sanitized record, serializing writers around the retention pass.
pub fn persist_workflow_run(value: &Value) -> io::Result<()> {
    let value = sanitized_record(value)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .expect("validated UUID");
    let directory = runs_directory();
    create_private_directory(&directory)?;
    let _lock = RUN_STORE_LOCK
        .lock()
        .map_err(|_| io::Error::other("workflow run store lock poisoned"))?;
    let destination = directory.join(format!("{id}.json"));
    let mut temporary = NamedTempFile::new_in(&directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    serde_json::to_writer_pretty(temporary.as_file_mut(), &value)?;
    temporary.as_file_mut().write_all(b"\n")?;
    temporary.as_file_mut().sync_all()?;
    temporary
        .persist(&destination)
        .map_err(|error| error.error)?;
    prune_old_runs(&directory)?;
    Ok(())
}

/// Persist a checkpoint. Best-effort failures are warned and ignored; required failures return.
pub fn checkpoint_workflow_run(value: &Value, policy: PersistenceFailurePolicy) -> io::Result<()> {
    match persist_workflow_run(value) {
        Ok(()) => Ok(()),
        Err(error) if policy == PersistenceFailurePolicy::BestEffort => {
            let id = value
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| is_uuid(id))
                .unwrap_or("unknown");
            eprintln!(
                "[workflow] Could not checkpoint run {id}; continuing: {}",
                sanitize_error(&error.to_string())
            );
            Ok(())
        }
        Err(error) => Err(io::Error::new(
            error.kind(),
            format!(
                "Required workflow checkpoint failed: {}",
                sanitize_error(&error.to_string())
            ),
        )),
    }
}

fn parse_record(value: Value) -> Option<PersistedWorkflowRun> {
    validate_record(&value).ok()?;
    let object = value.as_object()?;
    Some(PersistedWorkflowRun {
        id: object.get("id")?.as_str()?.into(),
        workflow_name: object.get("workflowName")?.as_str()?.into(),
        started_at: object.get("startedAt")?.as_str()?.into(),
        finished_at: object
            .get("finishedAt")
            .and_then(Value::as_str)
            .map(str::to_owned),
        status: object.get("status")?.as_str()?.into(),
        error: object
            .get("error")
            .and_then(Value::as_str)
            .map(str::to_owned),
        steps: object.get("steps")?.as_array()?.clone(),
        metadata: object.get("metadata")?.as_object()?.clone(),
        workflow_definition_fingerprint: object
            .get("workflowDefinitionFingerprint")
            .and_then(Value::as_str)
            .map(str::to_owned),
        persistence_failure_policy: object
            .get("persistenceFailurePolicy")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

/// Load a record by UUID, distinguishing absence from invalid JSON or an invalid schema.
pub fn lookup_workflow_run(id: &str) -> io::Result<WorkflowRunLookup> {
    if !is_uuid(id) {
        return Ok(WorkflowRunLookup::Missing);
    }
    let normalized = id.to_ascii_lowercase();
    let path = runs_directory().join(format!("{normalized}.json"));
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(WorkflowRunLookup::Missing);
        }
        Err(error) => return Err(error),
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Ok(WorkflowRunLookup::Corrupt);
    };
    match parse_record(value) {
        Some(run) if run.id == normalized => Ok(WorkflowRunLookup::Found(run)),
        _ => Ok(WorkflowRunLookup::Corrupt),
    }
}

/// Return valid records in descending `startedAt` order; malformed records are omitted.
pub fn recent_workflow_runs(limit: usize) -> io::Result<Vec<PersistedWorkflowRun>> {
    if limit == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "run history limit must be a positive integer",
        ));
    }
    let directory = runs_directory();
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut runs = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        if entry
            .path()
            .extension()
            .and_then(|extension| extension.to_str())
            != Some("json")
        {
            continue;
        }
        let Ok(text) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if let Some(run) = parse_record(value) {
            runs.push(run);
        }
    }
    runs.sort_by(|left, right| {
        right
            .started_at
            .cmp(&left.started_at)
            .then_with(|| right.id.cmp(&left.id))
    });
    runs.truncate(limit);
    Ok(runs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{LazyLock, Mutex};
    use std::thread;

    static ENV_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
    fn test_directory() -> (tempfile::TempDir, std::sync::MutexGuard<'static, ()>) {
        let guard = ENV_LOCK.lock().unwrap();
        let root = tempfile::tempdir().unwrap();
        unsafe {
            std::env::set_var("SOFTWARE_FACTORY_RUNS_DIR", root.path());
        }
        (root, guard)
    }
    fn record(id: &str, seconds: u32) -> Value {
        json!({"id":id,"workflowName":"workflow","startedAt":format!("2024-01-01T00:00:{seconds:02}.000Z"),"status":"succeeded","steps":[{"name":"step","attempt":1,"status":"succeeded","startedAt":"2024-01-01T00:00:00.000Z","finishedAt":"2024-01-01T00:00:01.000Z"}],"metadata":{}})
    }
    fn uuid(index: u32) -> String {
        format!("00000000-0000-4000-8000-{index:012x}")
    }

    #[test]
    fn writes_atomically_and_loads_typed_record() {
        let (_root, _guard) = test_directory();
        let value = record(&uuid(1), 0);
        persist_workflow_run(&value).unwrap();
        match lookup_workflow_run(&uuid(1)).unwrap() {
            WorkflowRunLookup::Found(run) => {
                assert_eq!(run.id, uuid(1));
                assert_eq!(run.workflow_name, "workflow");
            }
            other => panic!("unexpected lookup result: {other:?}"),
        }
        assert!(!runs_directory().join(".workflow-runs.lock").exists());
    }

    #[test]
    fn creates_private_directory_and_record_on_unix() {
        let (_root, _guard) = test_directory();
        persist_workflow_run(&record(&uuid(2), 0)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(runs_directory()).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(runs_directory().join(format!("{}.json", uuid(2))))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn distinguishes_missing_corrupt_and_unsafe_ids() {
        let (_root, _guard) = test_directory();
        assert_eq!(
            lookup_workflow_run(&uuid(3)).unwrap(),
            WorkflowRunLookup::Missing
        );
        fs::write(
            runs_directory().join(format!("{}.json", uuid(4))),
            "{broken",
        )
        .unwrap();
        assert_eq!(
            lookup_workflow_run(&uuid(4)).unwrap(),
            WorkflowRunLookup::Corrupt
        );
        assert_eq!(
            lookup_workflow_run("../../private").unwrap(),
            WorkflowRunLookup::Missing
        );
    }

    #[test]
    fn validates_timestamps_schema_and_uuid_on_persistence_and_load() {
        let (_root, _guard) = test_directory();
        let mut bad = record(&uuid(5), 0);
        bad["startedAt"] = json!("2024-02-30T00:00:00.000Z");
        assert_eq!(
            persist_workflow_run(&bad).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        let mut invalid = record(&uuid(6), 0);
        invalid["startedAt"] = json!("0");
        fs::write(
            runs_directory().join(format!("{}.json", uuid(6))),
            invalid.to_string(),
        )
        .unwrap();
        assert_eq!(
            lookup_workflow_run(&uuid(6)).unwrap(),
            WorkflowRunLookup::Corrupt
        );
        assert!(!valid_timestamp("2024-02-30T00:00:00.000Z"));
        assert!(valid_timestamp("2024-02-29T23:59:59.999Z"));
    }

    #[test]
    fn sanitizes_errors_and_whitelists_metadata() {
        let mut value = record(&uuid(7), 0);
        value["error"] = json!("Bearer secret API_TOKEN=hidden");
        value["metadata"] = json!({"beadId":"safe","privateValue":"secret","findingBeadIds":["one"],"projectValidationEvidence":[{"attempt":1,"sourceFingerprint":format!("{}:{}", "a".repeat(40), "b".repeat(40)),"sourceStable":true,"checks":[{"tool":"tsc","passed":false,"summary":"TOKEN=bad"},{"tool":"evil","passed":true,"summary":"x"}]}]});
        let result = sanitized_record(&value).unwrap();
        assert_eq!(result["metadata"]["beadId"], "safe");
        assert!(result["metadata"].get("privateValue").is_none());
        assert_eq!(
            result["metadata"]["projectValidationEvidence"][0]["checks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(!result.to_string().contains("hidden"));
        assert!(!result.to_string().contains("bad"));
    }

    #[test]
    fn retention_and_concurrent_writes_never_exceed_limit() {
        let (_root, _guard) = test_directory();
        for i in 0..101 {
            persist_workflow_run(&record(&uuid(i), i % 60)).unwrap();
        }
        assert_eq!(recent_workflow_runs(200).unwrap().len(), 100);
        let threads: Vec<_> = (200..320)
            .map(|i| {
                thread::spawn(move || persist_workflow_run(&record(&uuid(i), i % 60)).unwrap())
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        let count = fs::read_dir(runs_directory())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|ext| ext.to_str()) == Some("json"))
            .count();
        assert!(count <= MAX_RUN_RECORDS);
    }
    #[test]
    fn checkpoint_respects_best_effort_and_required_policies() {
        let (root, _guard) = test_directory();
        let blocker = root.path().join("not-a-directory");
        fs::write(&blocker, "block").unwrap();
        unsafe {
            std::env::set_var("SOFTWARE_FACTORY_RUNS_DIR", &blocker);
        }
        let value = record(&uuid(8), 0);
        assert!(checkpoint_workflow_run(&value, PersistenceFailurePolicy::BestEffort).is_ok());
        assert!(checkpoint_workflow_run(&value, PersistenceFailurePolicy::Required).is_err());
    }
}
