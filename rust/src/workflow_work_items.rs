//! Durable, versioned workflow work items.
//!
//! This module persists caller-provided JSON and validates it through validators supplied by
//! the caller. It does not construct providers, execute workflow actions, or own schemas.

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tempfile::NamedTempFile;
use uuid::Uuid;

const MAX_WORK_ITEM_BYTES: usize = 1_048_576;
const MAX_APPROVALS: usize = 100;
static WORK_ITEM_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

pub type PayloadValidator = Box<dyn Fn(&Value) -> Result<(), String> + Send + Sync>;
pub type StageValidator = Box<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// Runtime validators remain owned by the caller and are invoked on reads and writes.
pub struct WorkItemSchemas {
    pub inputs: PayloadValidator,
    pub artifacts: BTreeMap<String, PayloadValidator>,
    pub stage: Option<StageValidator>,
}

impl WorkItemSchemas {
    pub fn new(inputs: impl Fn(&Value) -> Result<(), String> + Send + Sync + 'static) -> Self {
        Self {
            inputs: Box::new(inputs),
            artifacts: BTreeMap::new(),
            stage: None,
        }
    }

    fn validate_payload(&self, inputs: &Value, artifacts: &Value) -> io::Result<()> {
        if !inputs.is_object() || !artifacts.is_object() {
            return Err(invalid(
                "work-item inputs and artifacts must be JSON objects",
            ));
        }
        (self.inputs)(inputs).map_err(invalid)?;
        let values = artifacts.as_object().expect("checked object");
        for (name, value) in values {
            let validator = self
                .artifacts
                .get(name)
                .ok_or_else(|| invalid(format!("undeclared work-item artifact {name:?}")))?;
            validator(value).map_err(invalid)?;
        }
        Ok(())
    }

    fn validate_stage(&self, stage: &str) -> io::Result<()> {
        if let Some(validate) = &self.stage {
            validate(stage).map_err(invalid)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WorkItem {
    pub version: u8,
    pub id: String,
    pub title: String,
    pub status: WorkItemStatus,
    pub stage: String,
    pub inputs: Value,
    pub artifacts: Map<String, Value>,
    pub approvals: Vec<WorkItemApproval>,
    pub revision: u64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkItemStatus {
    Active,
    Paused,
    Completed,
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub enum WorkItemApproval {
    Pending {
        id: String,
        evidence_digest: String,
        bound_revision: u64,
        requested_at: String,
        requested_by: Option<String>,
    },
    Approved {
        id: String,
        evidence_digest: String,
        bound_revision: u64,
        requested_at: String,
        requested_by: Option<String>,
        decided_at: String,
        decided_by: String,
    },
    Rejected {
        id: String,
        evidence_digest: String,
        bound_revision: u64,
        requested_at: String,
        requested_by: Option<String>,
        decided_at: String,
        decided_by: String,
    },
    Superseded {
        id: String,
        evidence_digest: String,
        bound_revision: u64,
        requested_at: String,
        requested_by: Option<String>,
        superseded_at: String,
    },
}

/// The work item stays inline to avoid allocating on the common read path.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq)]
pub enum WorkItemLookup {
    Found(WorkItem),
    Missing,
    Corrupt,
}

pub struct CreateWorkItem {
    pub id: Option<String>,
    pub title: String,
    pub stage: String,
    pub inputs: Value,
}

#[derive(Default)]
pub struct WorkItemUpdate {
    pub stage: Option<String>,
    pub status: Option<WorkItemStatus>,
    pub artifacts: Map<String, Value>,
}

pub struct ApprovalRequest {
    pub evidence_digest: String,
    pub requested_by: Option<String>,
}
pub struct ApprovalDecision {
    pub approval_id: String,
    pub evidence_digest: String,
    pub approved: bool,
    pub decided_by: String,
}

/// Store configuration snapshots the directory and clock, making tests deterministic.
pub struct WorkItemStore {
    directory: PathBuf,
    now: Box<dyn Fn() -> String + Send + Sync>,
}

impl Default for WorkItemStore {
    fn default() -> Self {
        let directory = std::env::var_os("SOFTWARE_FACTORY_WORK_ITEMS_DIR")
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                let home = if cfg!(windows) {
                    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
                } else {
                    std::env::var_os("HOME")
                };
                home.map(|home| PathBuf::from(home).join(".software-factory/work-items"))
            })
            .unwrap_or_else(|| PathBuf::from(".software-factory/work-items"));
        Self::with_clock(directory, || {
            Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
        })
    }
}

impl WorkItemStore {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self::with_clock(directory, || {
            Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
        })
    }

    pub fn with_clock(
        directory: impl Into<PathBuf>,
        now: impl Fn() -> String + Send + Sync + 'static,
    ) -> Self {
        Self {
            directory: directory.into(),
            now: Box::new(now),
        }
    }

    fn timestamp(&self) -> io::Result<String> {
        let value = (self.now)();
        valid_timestamp(&value)?;
        Ok(value)
    }
    pub fn create(
        &self,
        options: CreateWorkItem,
        schemas: &WorkItemSchemas,
    ) -> io::Result<WorkItem> {
        let id = options.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let id = valid_uuid(&id)?;
        let title = options.title.trim().to_owned();
        let stage = options.stage.trim().to_owned();
        validate_title(&title)?;
        validate_stage_text(&stage)?;
        schemas.validate_stage(&stage)?;
        schemas.validate_payload(&options.inputs, &Value::Object(Map::new()))?;
        let timestamp = self.timestamp()?;
        let item = WorkItem {
            version: 1,
            id,
            title,
            status: WorkItemStatus::Active,
            stage,
            inputs: options.inputs,
            artifacts: Map::new(),
            approvals: Vec::new(),
            revision: 1,
            created_at: timestamp.clone(),
            updated_at: timestamp,
        };
        let _guard = lock()?;
        self.write(&item, true)?;
        Ok(item)
    }

    pub fn read(&self, id: &str, schemas: &WorkItemSchemas) -> io::Result<WorkItemLookup> {
        let id = valid_uuid(id)?;
        let mut file = match fs::File::open(self.path(&id)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(WorkItemLookup::Missing);
            }
            Err(error) => return Err(error),
        };
        let mut bytes = Vec::with_capacity(MAX_WORK_ITEM_BYTES.min(8192));
        Read::take(&mut file, (MAX_WORK_ITEM_BYTES + 1) as u64).read_to_end(&mut bytes)?;
        if bytes.len() > MAX_WORK_ITEM_BYTES {
            return Ok(WorkItemLookup::Corrupt);
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            return Ok(WorkItemLookup::Corrupt);
        };
        let item = serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|value| decode(value, schemas).ok());
        Ok(match item {
            Some(item) if item.id == id => WorkItemLookup::Found(item),
            _ => WorkItemLookup::Corrupt,
        })
    }

    pub fn list(&self, schemas: &WorkItemSchemas) -> io::Result<Vec<WorkItemLookup>> {
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut paths = Vec::new();
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let item_path = entry.path();
            if item_path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            let Some(id) = item_path.file_stem().and_then(|name| name.to_str()) else {
                continue;
            };
            if valid_uuid(id).is_err() {
                continue;
            }
            paths.push(item_path);
        }
        paths.sort();
        paths
            .into_iter()
            .map(|path| {
                let Some(id) = path.file_stem().and_then(|name| name.to_str()) else {
                    return Ok(WorkItemLookup::Corrupt);
                };
                self.read(id, schemas)
            })
            .collect()
    }

    pub fn update(
        &self,
        id: &str,
        expected_revision: u64,
        update: WorkItemUpdate,
        schemas: &WorkItemSchemas,
    ) -> io::Result<WorkItem> {
        let _guard = lock()?;
        let mut item = self.found(id, schemas)?;
        expect_revision(&item, expected_revision)?;
        if item
            .approvals
            .last()
            .is_some_and(WorkItemApproval::is_pending)
            && update.status == Some(WorkItemStatus::Active)
        {
            return Err(invalid(
                "a pending approval must be explicitly decided before resuming",
            ));
        }
        apply_update(&mut item, update, schemas)?;
        item.revision = item
            .revision
            .checked_add(1)
            .ok_or_else(|| invalid("work-item revision overflow"))?;
        item.updated_at = self.timestamp()?;
        self.write(&item, false)?;
        Ok(item)
    }

    pub fn request_approval(
        &self,
        id: &str,
        expected_revision: u64,
        request: ApprovalRequest,
        schemas: &WorkItemSchemas,
    ) -> io::Result<WorkItem> {
        validate_digest(&request.evidence_digest)?;
        let requested_by = request.requested_by.map(|by| by.trim().to_owned());
        if let Some(by) = &requested_by {
            validate_person(by)?;
        }
        let _guard = lock()?;
        let mut item = self.found(id, schemas)?;
        expect_revision(&item, expected_revision)?;
        if !matches!(item.status, WorkItemStatus::Active | WorkItemStatus::Paused) {
            return Err(invalid("approval requires an active or paused work item"));
        }
        if matches!(item.approvals.last(), Some(WorkItemApproval::Pending { bound_revision, .. }) if *bound_revision == expected_revision)
        {
            return Err(invalid(
                "work item already has a pending approval for this revision",
            ));
        }
        if item.approvals.len() >= MAX_APPROVALS {
            return Err(invalid("work-item approval history limit reached"));
        }
        let next_revision = expected_revision
            .checked_add(1)
            .ok_or_else(|| invalid("work-item revision overflow"))?;
        let now = self.timestamp()?;
        if let Some(WorkItemApproval::Pending {
            id,
            evidence_digest,
            bound_revision,
            requested_at,
            requested_by,
        }) = item.approvals.last().cloned()
        {
            *item.approvals.last_mut().expect("last approval exists") =
                WorkItemApproval::Superseded {
                    id,
                    evidence_digest,
                    bound_revision,
                    requested_at,
                    requested_by,
                    superseded_at: now.clone(),
                };
        }
        item.approvals.push(WorkItemApproval::Pending {
            id: Uuid::new_v4().to_string(),
            evidence_digest: request.evidence_digest,
            bound_revision: next_revision,
            requested_at: now.clone(),
            requested_by,
        });
        item.status = WorkItemStatus::Paused;
        self.finish_write(item, now)
    }

    pub fn decide_approval(
        &self,
        id: &str,
        expected_revision: u64,
        mut decision: ApprovalDecision,
        schemas: &WorkItemSchemas,
    ) -> io::Result<WorkItem> {
        valid_uuid(&decision.approval_id)?;
        validate_digest(&decision.evidence_digest)?;
        decision.decided_by = decision.decided_by.trim().to_owned();
        validate_person(&decision.decided_by)?;
        let _guard = lock()?;
        let mut item = self.found(id, schemas)?;
        expect_revision(&item, expected_revision)?;
        let pending = match item.approvals.last_mut() {
            Some(WorkItemApproval::Pending {
                id,
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            }) if id == &decision.approval_id
                && *bound_revision == expected_revision
                && item.status == WorkItemStatus::Paused =>
            {
                if evidence_digest != &decision.evidence_digest {
                    return Err(invalid("approval evidence digest does not match"));
                }
                let decided_at = self.timestamp()?;
                let replaced = if decision.approved {
                    WorkItemApproval::Approved {
                        id: id.clone(),
                        evidence_digest: evidence_digest.clone(),
                        bound_revision: *bound_revision,
                        requested_at: requested_at.clone(),
                        requested_by: requested_by.clone(),
                        decided_at,
                        decided_by: decision.decided_by,
                    }
                } else {
                    WorkItemApproval::Rejected {
                        id: id.clone(),
                        evidence_digest: evidence_digest.clone(),
                        bound_revision: *bound_revision,
                        requested_at: requested_at.clone(),
                        requested_by: requested_by.clone(),
                        decided_at,
                        decided_by: decision.decided_by,
                    }
                };
                *item.approvals.last_mut().unwrap() = replaced;
                decision.approved
            }
            _ => {
                return Err(invalid(
                    "approval is stale or no longer pending for this revision",
                ));
            }
        };
        item.status = if pending {
            WorkItemStatus::Active
        } else {
            WorkItemStatus::Failed
        };
        let now = self.timestamp()?;
        self.finish_write(item, now)
    }

    fn found(&self, id: &str, schemas: &WorkItemSchemas) -> io::Result<WorkItem> {
        match self.read(id, schemas)? {
            WorkItemLookup::Found(item) => Ok(item),
            WorkItemLookup::Missing => {
                Err(io::Error::new(io::ErrorKind::NotFound, "work item missing"))
            }
            WorkItemLookup::Corrupt => Err(invalid("work item is corrupt")),
        }
    }

    fn finish_write(&self, mut item: WorkItem, now: String) -> io::Result<WorkItem> {
        item.revision = item
            .revision
            .checked_add(1)
            .ok_or_else(|| invalid("work-item revision overflow"))?;
        item.updated_at = now;
        self.write(&item, false)?;
        Ok(item)
    }

    fn path(&self, id: &str) -> PathBuf {
        self.directory.join(format!("{id}.json"))
    }

    fn write(&self, item: &WorkItem, create_only: bool) -> io::Result<()> {
        let value = encode(item);
        let mut temporary = private_tempfile(&self.directory)?;
        serde_json::to_writer_pretty(temporary.as_file_mut(), &value)?;
        temporary.as_file_mut().write_all(b"\n")?;
        temporary.as_file_mut().sync_all()?;
        let bytes = temporary.as_file().metadata()?.len();
        if bytes as usize > MAX_WORK_ITEM_BYTES {
            return Err(invalid("work item exceeds 1 MiB"));
        }
        if create_only {
            temporary
                .persist_noclobber(self.path(&item.id))
                .map_err(|error| error.error)?;
        } else {
            temporary
                .persist(self.path(&item.id))
                .map_err(|error| error.error)?;
        }
        Ok(())
    }
}

impl WorkItemApproval {
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Pending { id, .. }
            | Self::Approved { id, .. }
            | Self::Rejected { id, .. }
            | Self::Superseded { id, .. } => id,
        }
    }

    fn is_pending(&self) -> bool {
        matches!(self, Self::Pending { .. })
    }
}

fn apply_update(
    item: &mut WorkItem,
    update: WorkItemUpdate,
    schemas: &WorkItemSchemas,
) -> io::Result<()> {
    if let Some(stage) = update.stage {
        let stage = stage.trim().to_owned();
        validate_stage_text(&stage)?;
        schemas.validate_stage(&stage)?;
        item.stage = stage;
    }
    if let Some(status) = update.status {
        item.status = status;
    }
    for (name, value) in update.artifacts {
        item.artifacts.insert(name, value);
    }
    schemas.validate_payload(&item.inputs, &Value::Object(item.artifacts.clone()))
}

fn decode(value: Value, schemas: &WorkItemSchemas) -> io::Result<WorkItem> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("work item must be an object"))?;
    const FIELDS: &[&str] = &[
        "version",
        "id",
        "title",
        "status",
        "stage",
        "inputs",
        "artifacts",
        "approvals",
        "revision",
        "createdAt",
        "updatedAt",
    ];
    if object.keys().any(|key| !FIELDS.contains(&key.as_str()))
        || FIELDS
            .iter()
            .filter(|key| **key != "approvals")
            .any(|key| !object.contains_key(*key))
    {
        return Err(invalid("work item has unknown or missing fields"));
    }
    let string = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| invalid(format!("{key} must be a string")))
            .map(str::to_owned)
    };
    if object.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(invalid("unsupported work-item version"));
    }
    let id = valid_uuid(&string("id")?)?;
    let title = string("title")?.trim().to_owned();
    validate_title(&title)?;
    let stage = string("stage")?.trim().to_owned();
    validate_stage_text(&stage)?;
    schemas.validate_stage(&stage)?;
    let status = parse_status(&string("status")?)?;
    let inputs = object["inputs"].clone();
    let artifacts = object["artifacts"]
        .as_object()
        .ok_or_else(|| invalid("artifacts must be an object"))?
        .clone();
    schemas.validate_payload(&inputs, &Value::Object(artifacts.clone()))?;
    let revision = object
        .get("revision")
        .and_then(Value::as_u64)
        .filter(|revision| *revision > 0)
        .ok_or_else(|| invalid("revision must be positive"))?;
    let created_at = string("createdAt")?;
    let updated_at = string("updatedAt")?;
    valid_timestamp(&created_at)?;
    valid_timestamp(&updated_at)?;
    let approvals = match object.get("approvals") {
        None => Vec::new(),
        Some(Value::Array(values)) if values.len() <= MAX_APPROVALS => values
            .iter()
            .map(parse_approval)
            .collect::<io::Result<Vec<_>>>()?,
        Some(Value::Array(_)) => return Err(invalid("approval history exceeds 100 entries")),
        _ => return Err(invalid("approvals must be an array")),
    };
    Ok(WorkItem {
        version: 1,
        id,
        title,
        status,
        stage,
        inputs,
        artifacts,
        approvals,
        revision,
        created_at,
        updated_at,
    })
}

fn parse_approval(value: &Value) -> io::Result<WorkItemApproval> {
    let object = value
        .as_object()
        .ok_or_else(|| invalid("approval must be an object"))?;
    let text = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| invalid(format!("approval {key} must be a string")))
    };
    let id = valid_uuid(text("id")?)?;
    let digest = text("evidenceDigest")?.to_owned();
    validate_digest(&digest)?;
    let revision = object
        .get("boundRevision")
        .and_then(Value::as_u64)
        .filter(|revision| *revision > 0)
        .ok_or_else(|| invalid("approval boundRevision must be positive"))?;
    let requested_at = text("requestedAt")?.to_owned();
    valid_timestamp(&requested_at)?;
    let requested_by = object
        .get("requestedBy")
        .map(|value| {
            value
                .as_str()
                .ok_or_else(|| invalid("requestedBy must be a string"))
        })
        .transpose()?
        .map(|value| value.trim().to_owned());
    if let Some(by) = &requested_by {
        validate_person(by)?;
    }
    let status = text("status")?;
    let mut allowed = vec![
        "id",
        "status",
        "evidenceDigest",
        "boundRevision",
        "requestedAt",
    ];
    if requested_by.is_some() {
        allowed.push("requestedBy");
    }
    let decision = match status {
        "pending" => WorkItemApproval::Pending {
            id,
            evidence_digest: digest,
            bound_revision: revision,
            requested_at,
            requested_by,
        },
        "approved" | "rejected" => {
            allowed.push("decision");
            let decision = object
                .get("decision")
                .and_then(Value::as_object)
                .ok_or_else(|| invalid("approval decision is required"))?;
            if decision.len() != 2
                || decision
                    .keys()
                    .any(|key| key != "decidedAt" && key != "decidedBy")
            {
                return Err(invalid("invalid approval decision fields"));
            }
            let at = decision
                .get("decidedAt")
                .and_then(Value::as_str)
                .ok_or_else(|| invalid("decidedAt must be a string"))?
                .to_owned();
            valid_timestamp(&at)?;
            let by = decision
                .get("decidedBy")
                .and_then(Value::as_str)
                .ok_or_else(|| invalid("decidedBy must be a string"))?
                .trim()
                .to_owned();
            validate_person(&by)?;
            if status == "approved" {
                WorkItemApproval::Approved {
                    id,
                    evidence_digest: digest,
                    bound_revision: revision,
                    requested_at,
                    requested_by,
                    decided_at: at,
                    decided_by: by,
                }
            } else {
                WorkItemApproval::Rejected {
                    id,
                    evidence_digest: digest,
                    bound_revision: revision,
                    requested_at,
                    requested_by,
                    decided_at: at,
                    decided_by: by,
                }
            }
        }
        "superseded" => {
            allowed.push("supersededAt");
            let at = text("supersededAt")?.to_owned();
            valid_timestamp(&at)?;
            WorkItemApproval::Superseded {
                id,
                evidence_digest: digest,
                bound_revision: revision,
                requested_at,
                requested_by,
                superseded_at: at,
            }
        }
        _ => return Err(invalid("invalid approval status")),
    };
    if object.len() != allowed.len() || object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid("approval has unknown or missing fields"));
    }
    Ok(decision)
}

fn encode(item: &WorkItem) -> Value {
    let mut approvals = Vec::new();
    for approval in &item.approvals {
        let (id, status, digest, revision, requested_at, requested_by) = match approval {
            WorkItemApproval::Pending {
                id,
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            } => (
                id,
                "pending",
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            ),
            WorkItemApproval::Approved {
                id,
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
                ..
            } => (
                id,
                "approved",
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            ),
            WorkItemApproval::Rejected {
                id,
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
                ..
            } => (
                id,
                "rejected",
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            ),
            WorkItemApproval::Superseded {
                id,
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
                ..
            } => (
                id,
                "superseded",
                evidence_digest,
                bound_revision,
                requested_at,
                requested_by,
            ),
        };
        let mut value = Map::new();
        value.insert("id".into(), Value::String(id.clone()));
        value.insert("status".into(), Value::String(status.into()));
        value.insert("evidenceDigest".into(), Value::String(digest.clone()));
        value.insert("boundRevision".into(), (*revision).into());
        value.insert("requestedAt".into(), Value::String(requested_at.clone()));
        if let Some(by) = requested_by {
            value.insert("requestedBy".into(), Value::String(by.clone()));
        }
        match approval {
            WorkItemApproval::Approved {
                decided_at,
                decided_by,
                ..
            }
            | WorkItemApproval::Rejected {
                decided_at,
                decided_by,
                ..
            } => {
                value.insert(
                    "decision".into(),
                    serde_json::json!({"decidedAt":decided_at,"decidedBy":decided_by}),
                );
            }
            WorkItemApproval::Superseded { superseded_at, .. } => {
                value.insert("supersededAt".into(), Value::String(superseded_at.clone()));
            }
            WorkItemApproval::Pending { .. } => {}
        }
        approvals.push(Value::Object(value));
    }
    serde_json::json!({"version":1,"id":item.id,"title":item.title,"status":status_text(item.status),"stage":item.stage,"inputs":item.inputs,"artifacts":item.artifacts,"approvals":approvals,"revision":item.revision,"createdAt":item.created_at,"updatedAt":item.updated_at})
}

fn valid_uuid(value: &str) -> io::Result<String> {
    let bytes = value.as_bytes();
    if bytes.len() != 36
        || [8, 13, 18, 23].iter().any(|index| bytes[*index] != b'-')
        || bytes
            .iter()
            .enumerate()
            .any(|(index, byte)| ![8, 13, 18, 23].contains(&index) && !byte.is_ascii_hexdigit())
    {
        return Err(invalid("invalid work-item UUID"));
    }
    Uuid::parse_str(value)
        .map(|uuid| uuid.hyphenated().to_string())
        .map_err(|_| invalid("invalid work-item UUID"))
}
fn validate_title(value: &str) -> io::Result<()> {
    if value.is_empty() || value.encode_utf16().count() > 300 {
        Err(invalid("title must contain 1 to 300 characters"))
    } else {
        Ok(())
    }
}
fn validate_stage_text(value: &str) -> io::Result<()> {
    if value.is_empty() || value.encode_utf16().count() > 200 {
        Err(invalid("stage must contain 1 to 200 characters"))
    } else {
        Ok(())
    }
}
fn validate_digest(value: &str) -> io::Result<()> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Err(invalid(
            "evidence digest must be 64 lowercase hexadecimal characters",
        ))
    } else {
        Ok(())
    }
}
fn validate_person(value: &str) -> io::Result<()> {
    if value.trim() != value || value.is_empty() || value.encode_utf16().count() > 200 {
        Err(invalid(
            "person must be trimmed and contain 1 to 200 characters",
        ))
    } else {
        Ok(())
    }
}
fn valid_timestamp(value: &str) -> io::Result<()> {
    DateTime::parse_from_rfc3339(value)
        .map(|_| ())
        .map_err(|_| invalid("invalid ISO timestamp"))
}
fn parse_status(value: &str) -> io::Result<WorkItemStatus> {
    match value {
        "active" => Ok(WorkItemStatus::Active),
        "paused" => Ok(WorkItemStatus::Paused),
        "completed" => Ok(WorkItemStatus::Completed),
        "failed" => Ok(WorkItemStatus::Failed),
        _ => Err(invalid("invalid work-item status")),
    }
}
fn status_text(value: WorkItemStatus) -> &'static str {
    match value {
        WorkItemStatus::Active => "active",
        WorkItemStatus::Paused => "paused",
        WorkItemStatus::Completed => "completed",
        WorkItemStatus::Failed => "failed",
    }
}
fn expect_revision(item: &WorkItem, expected: u64) -> io::Result<()> {
    if expected == item.revision {
        Ok(())
    } else {
        Err(invalid("work-item revision conflict"))
    }
}
fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}
fn lock() -> io::Result<std::sync::MutexGuard<'static, ()>> {
    WORK_ITEM_LOCK
        .lock()
        .map_err(|_| io::Error::other("work-item store lock poisoned"))
}

fn private_tempfile(directory: &Path) -> io::Result<NamedTempFile> {
    fs::create_dir_all(directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
    }
    let file = NamedTempFile::new_in(directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn schemas() -> WorkItemSchemas {
        let mut schemas = WorkItemSchemas::new(|value| {
            if value.get("name").is_some() {
                Ok(())
            } else {
                Err("name required".into())
            }
        });
        schemas.artifacts.insert(
            "count".into(),
            Box::new(|value| {
                if value.as_u64().is_some() {
                    Ok(())
                } else {
                    Err("count must be unsigned".into())
                }
            }),
        );
        schemas.stage = Some(Box::new(|value| {
            if value.starts_with("step-") {
                Ok(())
            } else {
                Err("bad stage".into())
            }
        }));
        schemas
    }
    fn store() -> (tempfile::TempDir, WorkItemStore) {
        let dir = tempfile::tempdir().unwrap();
        let ticks = std::sync::Arc::new(AtomicUsize::new(0));
        let clock_ticks = ticks.clone();
        let store = WorkItemStore::with_clock(dir.path(), move || {
            format!(
                "2024-01-01T00:00:{:02}.000Z",
                clock_ticks.fetch_add(1, Ordering::SeqCst)
            )
        });
        (dir, store)
    }
    fn create(store: &WorkItemStore, schemas: &WorkItemSchemas) -> WorkItem {
        store
            .create(
                CreateWorkItem {
                    id: Some("00000000-0000-4000-8000-000000000001".into()),
                    title: " Example ".into(),
                    stage: " step-one ".into(),
                    inputs: serde_json::json!({"name":"x"}),
                },
                schemas,
            )
            .unwrap()
    }
    const DIGEST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn persists_private_record_and_reads_it_back() {
        let (dir, store) = store();
        let schemas = schemas();
        let item = create(&store, &schemas);
        assert_eq!(
            store.read(&item.id, &schemas).unwrap(),
            WorkItemLookup::Found(item.clone())
        );
        assert!(matches!(
            store
                .read("00000000-0000-4000-8000-000000000002", &schemas)
                .unwrap(),
            WorkItemLookup::Missing
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(dir.path().join(format!("{}.json", item.id)))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn older_records_without_approval_history_remain_readable() {
        let (_dir, store) = store();
        let schemas = schemas();
        let item = create(&store, &schemas);
        let mut value = encode(&item);
        value.as_object_mut().unwrap().remove("approvals");
        fs::write(store.path(&item.id), serde_json::to_vec(&value).unwrap()).unwrap();
        let WorkItemLookup::Found(read) = store.read(&item.id, &schemas).unwrap() else {
            panic!("valid legacy work item should load");
        };
        assert!(read.approvals.is_empty());
    }

    #[test]
    fn oversized_work_item_is_reported_as_corrupt() {
        let (_dir, store) = store();
        let schemas = schemas();
        let item = create(&store, &schemas);
        fs::write(store.path(&item.id), vec![b' '; MAX_WORK_ITEM_BYTES + 1]).unwrap();
        assert_eq!(
            store.read(&item.id, &schemas).unwrap(),
            WorkItemLookup::Corrupt
        );
    }

    #[test]
    fn update_checks_revision_and_validates_merged_artifacts() {
        let (_dir, store) = store();
        let schemas = schemas();
        let item = create(&store, &schemas);
        assert!(
            store
                .update(&item.id, 2, WorkItemUpdate::default(), &schemas)
                .is_err()
        );
        let mut invalid = WorkItemUpdate::default();
        invalid
            .artifacts
            .insert("count".into(), serde_json::json!("bad"));
        assert!(store.update(&item.id, 1, invalid, &schemas).is_err());
        let mut update = WorkItemUpdate::default();
        update
            .artifacts
            .insert("count".into(), serde_json::json!(3));
        let updated = store.update(&item.id, 1, update, &schemas).unwrap();
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.artifacts["count"], 3);
    }

    #[test]
    fn approvals_reject_stale_and_wrong_evidence_then_supersede_old_request() {
        let (_dir, store) = store();
        let schemas = schemas();
        let item = create(&store, &schemas);
        let first = store
            .request_approval(
                &item.id,
                1,
                ApprovalRequest {
                    evidence_digest: DIGEST.into(),
                    requested_by: None,
                },
                &schemas,
            )
            .unwrap();
        assert!(
            store
                .decide_approval(
                    &item.id,
                    2,
                    ApprovalDecision {
                        approval_id: first.approvals[0].id().into(),
                        evidence_digest:
                            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                                .into(),
                        approved: true,
                        decided_by: "reviewer".into()
                    },
                    &schemas
                )
                .is_err()
        );
        let update = WorkItemUpdate {
            stage: Some("step-two".into()),
            ..WorkItemUpdate::default()
        };
        let changed = store.update(&item.id, 2, update, &schemas).unwrap();
        let second = store
            .request_approval(
                &item.id,
                changed.revision,
                ApprovalRequest {
                    evidence_digest: DIGEST.into(),
                    requested_by: None,
                },
                &schemas,
            )
            .unwrap();
        assert!(matches!(
            second.approvals[0],
            WorkItemApproval::Superseded { .. }
        ));
        assert!(
            store
                .decide_approval(
                    &item.id,
                    second.revision,
                    ApprovalDecision {
                        approval_id: first.approvals[0].id().into(),
                        evidence_digest: DIGEST.into(),
                        approved: true,
                        decided_by: "reviewer".into()
                    },
                    &schemas
                )
                .is_err()
        );
    }
}
