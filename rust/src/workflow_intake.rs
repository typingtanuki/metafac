//! Validated, authorized factory intake and authenticated GitHub webhook normalization.

use crate::workflow_work_items::{
    CreateWorkItem, WorkItem, WorkItemLookup, WorkItemSchemas, WorkItemStore,
};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::io;
const MAX_WEBHOOK_BODY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct FactoryIntakeRequest {
    pub source: String,
    pub idempotency_key: String,
    pub title: String,
    pub request: String,
    pub repository: Option<String>,
    pub source_url: Option<String>,
}

impl FactoryIntakeRequest {
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or("Factory intake request must be an object")?;
        strict_keys(
            object,
            &[
                "source",
                "idempotencyKey",
                "title",
                "request",
                "repository",
                "sourceUrl",
            ],
        )?;
        let source = text(object.get("source"), "source", 1, 32, true)?;
        if !["manual", "schedule", "github-issue", "github-pr-comment"].contains(&source.as_str()) {
            return Err("Invalid factory intake source".into());
        }
        let idempotency_key = text(object.get("idempotencyKey"), "idempotencyKey", 1, 500, true)?;
        let title = text(object.get("title"), "title", 1, 300, true)?;
        let request = text(object.get("request"), "request", 1, 16_000, false)?;
        let repository = optional_text(object.get("repository"), "repository", 1, 512)?;
        if repository.as_deref().is_some_and(|r| !valid_repository(r)) {
            return Err("Invalid factory intake repository".into());
        }
        let source_url = optional_text(object.get("sourceUrl"), "sourceUrl", 1, 2_000)?;
        if source_url
            .as_deref()
            .is_some_and(|url| url::Url::parse(url).is_err())
        {
            return Err("Invalid factory intake sourceUrl".into());
        }
        Ok(Self {
            source,
            idempotency_key,
            title,
            request,
            repository,
            source_url,
        })
    }
    fn value(&self) -> Value {
        json!({"source":self.source,"idempotencyKey":self.idempotency_key,"title":self.title,"request":self.request,"repository":self.repository,"sourceUrl":self.source_url})
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct FactoryIntakeResult {
    pub accepted: bool,
    pub work_item: WorkItem,
}
pub type FactoryIntakeAuthorizer<'a> =
    dyn Fn(&FactoryIntakeRequest) -> Result<bool, String> + Send + Sync + 'a;

/// Validates and authorizes a request before durably creating its intake work item.
pub fn accept_factory_intake(
    store: &WorkItemStore,
    schemas: &WorkItemSchemas,
    value: &Value,
    authorize: &FactoryIntakeAuthorizer<'_>,
) -> io::Result<FactoryIntakeResult> {
    let request = FactoryIntakeRequest::from_value(value).map_err(invalid)?;
    let authorized =
        authorize(&request).map_err(|_| invalid("Factory intake authorization failed"))?;
    if !authorized {
        return Err(invalid("Factory intake was not authorized"));
    }
    let item_id = deterministic_id(&request);
    match store.create(
        CreateWorkItem {
            id: Some(item_id.clone()),
            title: request.title.clone(),
            stage: "intake".into(),
            inputs: request.value(),
        },
        schemas,
    ) {
        Ok(work_item) => Ok(FactoryIntakeResult {
            accepted: true,
            work_item,
        }),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => match store
            .read(&item_id, schemas)?
        {
            WorkItemLookup::Found(existing) if same_request(&existing.inputs, &request.value()) => {
                Ok(FactoryIntakeResult {
                    accepted: false,
                    work_item: existing,
                })
            }
            _ => Err(invalid(
                "Factory intake idempotency record is unavailable or inconsistent",
            )),
        },
        Err(error) => Err(error),
    }
}

#[derive(Clone, Debug)]
pub struct GitHubWebhookIntake {
    pub event_name: String,
    pub action: String,
    pub delivery_id: String,
    pub raw_body: Vec<u8>,
    pub signature: String,
}

/// Verifies the GitHub SHA-256 webhook signature before parsing or authorizing its payload.
pub fn accept_github_webhook(
    store: &WorkItemStore,
    schemas: &WorkItemSchemas,
    input: &GitHubWebhookIntake,
    secret: &[u8],
    authorize: &FactoryIntakeAuthorizer<'_>,
) -> io::Result<FactoryIntakeResult> {
    if input.raw_body.len() > MAX_WEBHOOK_BODY_BYTES {
        return Err(invalid(
            "GitHub webhook body exceeds the 2 MiB safety limit",
        ));
    }
    if secret.is_empty() || !verify_github_signature(secret, &input.raw_body, &input.signature) {
        return Err(invalid("GitHub webhook signature verification failed"));
    }
    let _delivery_id = text(
        Some(&Value::String(input.delivery_id.clone())),
        "deliveryId",
        1,
        500,
        true,
    )
    .map_err(invalid)?;
    let payload: Value = serde_json::from_slice(&input.raw_body)
        .map_err(|_| invalid("Malformed GitHub webhook payload"))?;
    if payload.get("action").and_then(Value::as_str) != Some(input.action.as_str()) {
        return Err(invalid("GitHub webhook action does not match payload"));
    }
    let idempotency_key = webhook_idempotency_key(input);
    let request = if input.event_name == "issues" && input.action == "opened" {
        let (repository, issue) = webhook_base(&payload)?;
        let title = text(issue.get("title"), "issue.title", 1, 300, true).map_err(invalid)?;
        let body = match issue.get("body") {
            None | Some(Value::Null) => String::new(),
            Some(v) => text(Some(v), "issue.body", 0, 16_000, false).map_err(invalid)?,
        };
        let source_url = webhook_url(issue.get("html_url"), "issue.html_url")?;
        json!({"source":"github-issue","idempotencyKey":idempotency_key,"title":title,"request":if body.trim().is_empty(){title.clone()}else{body.trim().to_owned()},"repository":repository,"sourceUrl":source_url})
    } else if input.event_name == "issue_comment" && input.action == "created" {
        let (repository, issue) = webhook_base(&payload)?;
        if issue
            .get("pull_request")
            .and_then(Value::as_object)
            .is_none()
        {
            return Err(invalid("Malformed GitHub pull request comment payload"));
        }
        let number = issue
            .get("number")
            .and_then(Value::as_u64)
            .filter(|n| *n > 0)
            .ok_or_else(|| invalid("Invalid GitHub issue number"))?;
        let issue_title = text(issue.get("title"), "issue.title", 1, 300, true).map_err(invalid)?;
        let title = format!("PR #{number}: {issue_title}");
        let comment = payload
            .get("comment")
            .and_then(Value::as_object)
            .ok_or_else(|| invalid("Malformed GitHub comment"))?;
        let body = text(comment.get("body"), "comment.body", 1, 16_000, false).map_err(invalid)?;
        let source_url = webhook_url(issue.get("html_url"), "issue.html_url")?;
        json!({"source":"github-pr-comment","idempotencyKey":idempotency_key,"title":title,"request":body,"repository":repository,"sourceUrl":source_url})
    } else {
        return Err(invalid("Unsupported GitHub factory-intake event"));
    };
    accept_factory_intake(store, schemas, &request, authorize)
}

fn verify_github_signature(secret: &[u8], body: &[u8], supplied: &str) -> bool {
    let Some(hex) = supplied.strip_prefix("sha256=") else {
        return false;
    };
    if hex.len() != 64 {
        return false;
    }
    let mut key = [0u8; 64];
    if secret.len() > 64 {
        key[..32].copy_from_slice(&Sha256::digest(secret));
    } else {
        key[..secret.len()].copy_from_slice(secret);
    }
    let mut inner = Vec::with_capacity(64 + body.len());
    inner.extend(key.iter().map(|b| b ^ 0x36));
    inner.extend_from_slice(body);
    let inner_hash = Sha256::digest(&inner);
    let mut outer = Vec::with_capacity(96);
    outer.extend(key.iter().map(|b| b ^ 0x5c));
    outer.extend_from_slice(&inner_hash);
    let expected = Sha256::digest(&outer);
    let mut diff = 0u8;
    for (i, byte) in hex.as_bytes().chunks_exact(2).enumerate() {
        let Some(a) = hex_nibble(byte[0]) else {
            return false;
        };
        let Some(b) = hex_nibble(byte[1]) else {
            return false;
        };
        diff |= expected[i] ^ ((a << 4) | b);
    }
    diff == 0
}
fn hex_nibble(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}
fn webhook_base(payload: &Value) -> io::Result<(String, &Map<String, Value>)> {
    let repository = payload
        .get("repository")
        .and_then(Value::as_object)
        .and_then(|r| r.get("full_name"))
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Malformed GitHub repository"))?;
    if !valid_repository(repository) {
        return Err(invalid("Invalid GitHub repository"));
    }
    let issue = payload
        .get("issue")
        .and_then(Value::as_object)
        .ok_or_else(|| invalid("Malformed GitHub issue"))?;
    if issue
        .get("number")
        .and_then(Value::as_u64)
        .is_none_or(|n| n == 0)
    {
        return Err(invalid("Invalid GitHub issue number"));
    }
    Ok((repository.to_owned(), issue))
}
fn webhook_url(value: Option<&Value>, name: &str) -> io::Result<String> {
    let text = text(value, name, 1, 2_000, true).map_err(invalid)?;
    let parsed = url::Url::parse(&text).map_err(|_| invalid(format!("Invalid {name}")))?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err(invalid(format!("Invalid {name}")));
    }
    Ok(text)
}
fn webhook_idempotency_key(input: &GitHubWebhookIntake) -> String {
    let mut digest = Sha256::new();
    digest.update(b"metafac-github-webhook-v1\0");
    digest.update(input.event_name.as_bytes());
    digest.update([0]);
    digest.update(input.action.as_bytes());
    digest.update([0]);
    digest.update(&input.raw_body);
    let body_digest = digest.finalize();
    format!(
        "github:{}:{}:{}",
        input.event_name,
        input.action,
        body_digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}
fn same_request(a: &Value, b: &Value) -> bool {
    a == b
}
fn deterministic_id(request: &FactoryIntakeRequest) -> String {
    let mut h = Sha256::new();
    h.update(request.source.as_bytes());
    h.update([0]);
    h.update(request.idempotency_key.as_bytes());
    let mut bytes: [u8; 16] = h.finalize()[..16].try_into().expect("digest length");
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}
fn text(
    value: Option<&Value>,
    name: &str,
    min: usize,
    max: usize,
    trim: bool,
) -> Result<String, String> {
    let value = value
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Invalid factory intake {name}"))?;
    let out = if trim { value.trim() } else { value };
    if out.chars().count() < min || out.chars().count() > max {
        return Err(format!("Invalid factory intake {name}"));
    }
    Ok(out.to_owned())
}
fn optional_text(
    value: Option<&Value>,
    name: &str,
    min: usize,
    max: usize,
) -> Result<Option<String>, String> {
    value
        .map(|v| text(Some(v), name, min, max, true).map(Some))
        .unwrap_or(Ok(None))
}
fn strict_keys(object: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    if let Some(key) = object.keys().find(|key| !allowed.contains(&key.as_str())) {
        Err(format!("Unrecognized key: {key}"))
    } else {
        Ok(())
    }
}
fn valid_repository(repo: &str) -> bool {
    let mut parts = repo.split('/');
    let Some(owner) = parts.next() else {
        return false;
    };
    let Some(name) = parts.next() else {
        return false;
    };
    parts.next().is_none()
        && [owner, name].iter().all(|p| {
            !p.is_empty()
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
}
fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tempfile::tempdir;
    fn schemas() -> WorkItemSchemas {
        WorkItemSchemas::new(|v| {
            if v.get("source").is_some() {
                Ok(())
            } else {
                Err("missing source".into())
            }
        })
    }
    fn signature(secret: &[u8], body: &[u8]) -> String {
        // Exercise the verifier against a deterministic valid signature using the same standard HMAC construction.
        let mut key = [0u8; 64];
        key[..secret.len()].copy_from_slice(secret);
        let mut inner = Vec::from_iter(key.iter().map(|b| b ^ 0x36));
        inner.extend_from_slice(body);
        let ih = Sha256::digest(&inner);
        let mut outer = Vec::from_iter(key.iter().map(|b| b ^ 0x5c));
        outer.extend_from_slice(&ih);
        format!(
            "sha256={}",
            Sha256::digest(&outer)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        )
    }
    fn request() -> Value {
        json!({"source":"manual","idempotencyKey":"key-1","title":"Title","request":"Do work"})
    }
    #[test]
    fn authorization_rejection_and_malformed_input_do_not_create_items() {
        let dir = tempdir().unwrap();
        let store = WorkItemStore::new(dir.path());
        let schemas = schemas();
        assert!(
            accept_factory_intake(&store, &schemas, &request(), &|_| Ok(false))
                .unwrap_err()
                .to_string()
                .contains("not authorized")
        );
        let mut bad = request();
        bad["extra"] = json!(true);
        assert!(accept_factory_intake(&store, &schemas, &bad, &|_| Ok(true)).is_err());
        assert!(
            accept_factory_intake(&store, &schemas, &json!({"source":"manual"}), &|_| Ok(true))
                .is_err()
        );
    }
    #[test]
    fn webhook_retries_deduplicate_even_when_unsigned_delivery_id_changes() {
        let dir = tempdir().unwrap();
        let store = WorkItemStore::new(dir.path());
        let schemas = schemas();
        let body = br#"{"action":"opened","repository":{"full_name":"acme/app"},"issue":{"number":2,"title":"Issue","body":"","html_url":"https://github.com/acme/app/issues/2"}}"#;
        let secret = b"secret";
        let first_input = GitHubWebhookIntake {
            event_name: "issues".into(),
            action: "opened".into(),
            delivery_id: "delivery-1".into(),
            raw_body: body.to_vec(),
            signature: signature(secret, body),
        };
        let first =
            accept_github_webhook(&store, &schemas, &first_input, secret, &|_| Ok(true)).unwrap();
        let replay = GitHubWebhookIntake {
            delivery_id: "attacker-changed-this-header".into(),
            ..first_input
        };
        let second =
            accept_github_webhook(&store, &schemas, &replay, secret, &|_| Ok(true)).unwrap();
        assert!(first.accepted);
        assert!(!second.accepted);
        assert_eq!(first.work_item.id, second.work_item.id);
    }
    #[test]
    fn oversized_webhook_payload_is_rejected() {
        let dir = tempdir().unwrap();
        let store = WorkItemStore::new(dir.path());
        let schemas = schemas();
        let input = GitHubWebhookIntake {
            event_name: "issues".into(),
            action: "opened".into(),
            delivery_id: "delivery-1".into(),
            raw_body: vec![b'a'; MAX_WEBHOOK_BODY_BYTES + 1],
            signature: String::new(),
        };
        let error =
            accept_github_webhook(&store, &schemas, &input, b"secret", &|_| Ok(true)).unwrap_err();
        assert!(error.to_string().contains("2 MiB"));
    }
    #[test]
    fn authorization_precedes_durable_creation_and_retries_deduplicate() {
        let dir = tempdir().unwrap();
        let store = WorkItemStore::new(dir.path());
        let schemas = schemas();
        let calls = AtomicUsize::new(0);
        let first = accept_factory_intake(&store, &schemas, &request(), &|_| {
            calls.fetch_add(1, Ordering::Relaxed);
            assert!(store.list(&schemas).unwrap().is_empty());
            Ok(true)
        })
        .unwrap();
        assert!(first.accepted);
        let retry = accept_factory_intake(&store, &schemas, &request(), &|_| {
            calls.fetch_add(1, Ordering::Relaxed);
            Ok(true)
        })
        .unwrap();
        assert!(!retry.accepted);
        assert_eq!(retry.work_item.id, first.work_item.id);
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }
    #[test]
    fn webhook_normalizes_after_authentication_and_rejects_malformed_json() {
        let dir = tempdir().unwrap();
        let store = WorkItemStore::new(dir.path());
        let schemas = schemas();
        let body = b"{";
        let input = GitHubWebhookIntake {
            event_name: "issues".into(),
            action: "opened".into(),
            delivery_id: "d".into(),
            raw_body: body.to_vec(),
            signature: signature(b"s", body),
        };
        assert!(
            accept_github_webhook(&store, &schemas, &input, b"s", &|_| Ok(true))
                .unwrap_err()
                .to_string()
                .contains("Malformed")
        );
    }
}
