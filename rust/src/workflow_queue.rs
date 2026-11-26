//! Durable, single-process workflow queue backed by an atomic JSON file.
//!
//! This queue fences updates with lease tokens, but expired workers may still be
//! running and external side effects are not exactly-once.

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};
use tempfile::NamedTempFile;
use uuid::Uuid;

const VERSION: u64 = 1;
const MAX_QUEUE_BYTES: usize = 16 * 1024 * 1024;
const MAX_QUEUE_ITEMS: usize = 10_000;
const DEFAULT_LEASE_MS: u64 = 30_000;
const DEFAULT_MAX_ATTEMPTS: u32 = 3;
const DEFAULT_RETRY_DELAY_MS: u64 = 1_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueLease {
    pub worker_id: String,
    pub token: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueItem {
    pub id: String,
    pub work_item_id: String,
    pub idempotency_key: String,
    pub status: QueueStatus,
    pub attempts: u64,
    pub created_at: String,
    pub available_at: String,
    pub cancellation_requested: bool,
    pub lease: Option<QueueLease>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueueStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl QueueStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "succeeded" => Ok(Self::Succeeded),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err("Factory queue state is corrupt".into()),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EnqueueResult {
    pub accepted: bool,
    pub item: QueueItem,
}

#[derive(Clone, Debug)]
pub struct QueueOptions {
    pub file_path: Option<PathBuf>,
    pub max_concurrent_workers: u32,
    pub lease_ms: u64,
    pub max_attempts: u32,
    pub retry_delay_ms: u64,
}

impl Default for QueueOptions {
    fn default() -> Self {
        Self {
            file_path: None,
            max_concurrent_workers: 1,
            lease_ms: DEFAULT_LEASE_MS,
            max_attempts: DEFAULT_MAX_ATTEMPTS,
            retry_delay_ms: DEFAULT_RETRY_DELAY_MS,
        }
    }
}

pub type QueueClock = dyn Fn() -> DateTime<Utc> + Send + Sync;

pub struct WorkflowQueue {
    path: PathBuf,
    options: QueueOptions,
    clock: Arc<QueueClock>,
    lock: Arc<Mutex<()>>,
}

static FILE_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn path_lock(path: &Path) -> Result<Arc<Mutex<()>>, String> {
    let mut locks = FILE_LOCKS
        .lock()
        .map_err(|_| "Factory queue lock is poisoned".to_string())?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(path.to_path_buf(), Arc::downgrade(&lock));
    Ok(lock)
}

impl WorkflowQueue {
    pub fn open(options: QueueOptions) -> Result<Self, String> {
        Self::open_with_clock(options, Arc::new(Utc::now))
    }

    /// Constructs a queue with an injectable clock for deterministic tests.
    pub fn open_with_clock(options: QueueOptions, clock: Arc<QueueClock>) -> Result<Self, String> {
        if !(1..=1_000).contains(&options.max_concurrent_workers) {
            return Err("maxConcurrentWorkers must be between 1 and 1000".into());
        }
        if !(1_000..=86_400_000).contains(&options.lease_ms) {
            return Err("leaseMs must be between 1000 and 86400000".into());
        }
        if !(1..=100).contains(&options.max_attempts) {
            return Err("maxAttempts must be between 1 and 100".into());
        }
        if options.retry_delay_ms > 86_400_000 {
            return Err("retryDelayMs must be between 0 and 86400000".into());
        }
        let path = match options.file_path.clone() {
            Some(path) => absolute_path(path)?,
            None => {
                let configured = std::env::var_os("SOFTWARE_FACTORY_QUEUE_FILE");
                let path = if let Some(path) = configured {
                    PathBuf::from(path)
                } else {
                    let home = std::env::var_os("USERPROFILE")
                        .or_else(|| std::env::var_os("HOME"))
                        .ok_or("Unable to determine home directory")?;
                    PathBuf::from(home).join(".software-factory/queue.json")
                };
                absolute_path(path)?
            }
        };
        let lock = path_lock(&path)?;
        Ok(Self {
            path,
            options,
            clock,
            lock,
        })
    }

    pub fn enqueue(
        &self,
        work_item_id: &str,
        idempotency_key: &str,
    ) -> Result<EnqueueResult, String> {
        let work_item_id = validate_uuid(work_item_id)?;
        let key = idempotency_key.trim();
        if key.is_empty() || key.encode_utf16().count() > 500 {
            return Err("idempotencyKey must contain 1 to 500 characters".into());
        }
        self.mutate(|items, now| {
            if let Some(existing) = items.iter().find(|item| item.idempotency_key == key) {
                if existing.work_item_id != work_item_id {
                    return Err(
                        "Factory queue idempotency key is already bound to another work item"
                            .into(),
                    );
                }
                return Ok((
                    EnqueueResult {
                        accepted: false,
                        item: existing.clone(),
                    },
                    false,
                ));
            }
            if items.len() >= MAX_QUEUE_ITEMS {
                return Err("Factory queue has reached its item limit".into());
            }
            let timestamp = format_time(now);
            let item = QueueItem {
                id: Uuid::new_v4().to_string(),
                work_item_id,
                idempotency_key: key.to_owned(),
                status: QueueStatus::Queued,
                attempts: 0,
                created_at: timestamp.clone(),
                available_at: timestamp,
                cancellation_requested: false,
                lease: None,
            };
            items.push(item.clone());
            Ok((
                EnqueueResult {
                    accepted: true,
                    item,
                },
                true,
            ))
        })
    }

    pub fn claim(&self, worker_id: &str) -> Result<Option<QueueItem>, String> {
        let worker_id = worker_id.trim();
        if worker_id.is_empty() || worker_id.encode_utf16().count() > 200 {
            return Err("workerId must contain 1 to 200 characters".into());
        }
        self.mutate(|items, now| {
            let mut changed = recover_expired(items, now, self.options.max_attempts);
            let active = items
                .iter()
                .filter(|item| item.status == QueueStatus::Running && item.lease.is_some())
                .count();
            if active >= self.options.max_concurrent_workers as usize {
                return Ok((None, changed));
            }
            let Some(item) = items.iter_mut().find(|item| {
                item.status == QueueStatus::Queued
                    && parse_time(&item.available_at).is_ok_and(|time| time <= now)
            }) else {
                return Ok((None, changed));
            };
            item.status = QueueStatus::Running;
            item.attempts += 1;
            let expires_at = add_millis(now, self.options.lease_ms)?;
            item.lease = Some(QueueLease {
                worker_id: worker_id.to_owned(),
                token: Uuid::new_v4().to_string(),
                expires_at: format_time(expires_at),
            });
            changed = true;
            Ok((Some(item.clone()), changed))
        })
    }

    pub fn heartbeat(&self, item_id: &str, lease_token: &str) -> Result<QueueItem, String> {
        self.with_owned_lease(item_id, lease_token, |item, now| {
            let expires = add_millis(now, self.options.lease_ms)?;
            item.lease.as_mut().expect("owned lease exists").expires_at = format_time(expires);
            Ok(item.clone())
        })
    }

    pub fn complete(&self, item_id: &str, lease_token: &str) -> Result<QueueItem, String> {
        self.with_owned_lease(item_id, lease_token, |item, _| {
            item.status = if item.cancellation_requested {
                QueueStatus::Cancelled
            } else {
                QueueStatus::Succeeded
            };
            item.lease = None;
            Ok(item.clone())
        })
    }

    pub fn fail(
        &self,
        item_id: &str,
        lease_token: &str,
        retryable: bool,
    ) -> Result<QueueItem, String> {
        self.with_owned_lease(item_id, lease_token, |item, now| {
            item.lease = None;
            if item.cancellation_requested {
                item.status = QueueStatus::Cancelled;
            } else if retryable && item.attempts < self.options.max_attempts as u64 {
                item.status = QueueStatus::Queued;
                item.available_at = format_time(add_millis(now, self.options.retry_delay_ms)?);
            } else {
                item.status = QueueStatus::Failed;
            }
            Ok(item.clone())
        })
    }

    pub fn cancel(&self, item_id: &str) -> Result<QueueItem, String> {
        let item_id = validate_uuid(item_id)?;
        self.mutate(|items, _| {
            let item = items
                .iter_mut()
                .find(|item| item.id == item_id)
                .ok_or("Factory queue item was not found")?;
            match item.status {
                QueueStatus::Queued => item.status = QueueStatus::Cancelled,
                QueueStatus::Running => item.cancellation_requested = true,
                _ => {}
            }
            Ok((item.clone(), true))
        })
    }

    pub fn get(&self, item_id: &str) -> Result<Option<QueueItem>, String> {
        let item_id = validate_uuid(item_id)?;
        self.mutate(|items, now| {
            let changed = recover_expired(items, now, self.options.max_attempts);
            Ok((
                items.iter().find(|item| item.id == item_id).cloned(),
                changed,
            ))
        })
    }

    pub fn list(&self) -> Result<Vec<QueueItem>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Factory queue lock is poisoned".to_string())?;
        let (items, _) = self.load_state()?;
        Ok(items)
    }

    fn with_owned_lease<F>(
        &self,
        item_id: &str,
        token: &str,
        operation: F,
    ) -> Result<QueueItem, String>
    where
        F: FnOnce(&mut QueueItem, DateTime<Utc>) -> Result<QueueItem, String>,
    {
        let item_id = validate_uuid(item_id)?;
        let token = validate_uuid(token)?;
        self.mutate(|items, now| {
            let item = items
                .iter_mut()
                .find(|item| item.id == item_id)
                .ok_or("Factory queue item was not found")?;
            if item.status != QueueStatus::Running
                || item.lease.as_ref().is_none_or(|lease| lease.token != token)
            {
                return Err("Factory queue lease is stale or not owned by this worker".into());
            }
            if parse_time(&item.lease.as_ref().expect("lease checked").expires_at)? <= now {
                return Err("Factory queue lease has expired".into());
            }
            let result = operation(item, now)?;
            Ok((result, true))
        })
    }

    fn mutate<T, F>(&self, operation: F) -> Result<T, String>
    where
        F: FnOnce(&mut Vec<QueueItem>, DateTime<Utc>) -> Result<(T, bool), String>,
    {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "Factory queue lock is poisoned".to_string())?;
        let (mut items, _) = self.load_state()?;
        let now = (self.clock)();
        let (result, changed) = operation(&mut items, now)?;
        if changed {
            self.save_state(&items)?;
        }
        Ok(result)
    }

    fn load_state(&self) -> Result<(Vec<QueueItem>, bool), String> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok((Vec::new(), false));
            }
            Err(error) => return Err(format!("Factory queue state is unavailable: {error}")),
        };
        let metadata = file
            .metadata()
            .map_err(|error| format!("Factory queue state is unavailable: {error}"))?;
        if metadata.len() > MAX_QUEUE_BYTES as u64 {
            return Err("Factory queue file exceeds the size limit".into());
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take((MAX_QUEUE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("Factory queue state is unavailable: {error}"))?;
        if bytes.len() > MAX_QUEUE_BYTES {
            return Err("Factory queue file exceeds the size limit".into());
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| "Factory queue state is corrupt".to_string())?;
        parse_state(value, &self.options)
    }

    fn save_state(&self, items: &[QueueItem]) -> Result<(), String> {
        let value = state_value(items, &self.options);
        let mut bytes = serde_json::to_vec_pretty(&value)
            .map_err(|error| format!("Unable to encode factory queue state: {error}"))?;
        bytes.push(b'\n');
        if bytes.len() > MAX_QUEUE_BYTES {
            return Err("Factory queue file exceeds the size limit".into());
        }
        let parent = self
            .path
            .parent()
            .ok_or("Factory queue path has no parent directory")?;
        create_private_directories(parent)?;
        let mut temporary = NamedTempFile::new_in(parent)
            .map_err(|error| format!("Unable to create factory queue temporary file: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temporary
                .as_file()
                .set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|error| {
                    format!("Unable to secure factory queue temporary file: {error}")
                })?;
        }
        temporary
            .write_all(&bytes)
            .map_err(|error| format!("Unable to write factory queue state: {error}"))?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|error| format!("Unable to sync factory queue state: {error}"))?;
        temporary
            .persist(&self.path)
            .map_err(|error| format!("Unable to replace factory queue state: {}", error.error))?;
        Ok(())
    }
}

fn create_private_directories(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            create_private_directories(parent)?;
        }
    }
    match fs::create_dir(path) {
        Ok(()) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|error| {
                    format!("Unable to secure factory queue directory: {error}")
                })?;
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && path.is_dir() => Ok(()),
        Err(error) => Err(format!("Unable to create factory queue directory: {error}")),
    }
}

fn absolute_path(path: PathBuf) -> Result<PathBuf, String> {
    if path.is_absolute() {
        Ok(path)
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| format!("Unable to resolve factory queue path: {error}"))
    }
}

fn validate_uuid(value: &str) -> Result<String, String> {
    let uuid = Uuid::parse_str(value).map_err(|_| "Expected a valid UUID".to_string())?;
    if uuid.to_string() == value.to_ascii_lowercase()
        && uuid.get_version().is_some()
        && uuid.get_variant() == uuid::Variant::RFC4122
    {
        Ok(value.to_owned())
    } else {
        Err("Expected a valid UUID".into())
    }
}

fn format_time(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn parse_time(value: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value)
        .map(|time| time.with_timezone(&Utc))
        .map_err(|_| "Factory queue state is corrupt".into())
}
fn add_millis(time: DateTime<Utc>, millis: u64) -> Result<DateTime<Utc>, String> {
    let millis = i64::try_from(millis).map_err(|_| "Queue timestamp is out of range")?;
    time.checked_add_signed(Duration::milliseconds(millis))
        .ok_or_else(|| "Queue timestamp is out of range".into())
}

fn recover_expired(items: &mut [QueueItem], now: DateTime<Utc>, max_attempts: u32) -> bool {
    let mut changed = false;
    for item in items.iter_mut() {
        let expired = item.status == QueueStatus::Running
            && item.lease.as_ref().is_some_and(|lease| {
                parse_time(&lease.expires_at).is_ok_and(|expires| expires <= now)
            });
        if !expired {
            continue;
        }
        item.lease = None;
        if item.cancellation_requested {
            item.status = QueueStatus::Cancelled;
        } else if item.attempts >= max_attempts as u64 {
            item.status = QueueStatus::Failed;
        } else {
            item.status = QueueStatus::Queued;
            item.available_at = format_time(now);
        }
        changed = true;
    }
    changed
}

fn state_value(items: &[QueueItem], options: &QueueOptions) -> Value {
    let items: Vec<Value> = items.iter().map(item_value).collect();
    json!({"version": VERSION, "settings": settings_value(options), "items": items})
}
fn settings_value(options: &QueueOptions) -> Value {
    json!({"maxConcurrentWorkers": options.max_concurrent_workers, "leaseMs": options.lease_ms, "maxAttempts": options.max_attempts, "retryDelayMs": options.retry_delay_ms})
}
fn item_value(item: &QueueItem) -> Value {
    let mut value = json!({"id":item.id,"workItemId":item.work_item_id,"idempotencyKey":item.idempotency_key,"status":item.status.as_str(),"attempts":item.attempts,"createdAt":item.created_at,"availableAt":item.available_at,"cancellationRequested":item.cancellation_requested});
    if let Some(lease) = &item.lease {
        value["lease"] =
            json!({"workerId":lease.worker_id,"token":lease.token,"expiresAt":lease.expires_at});
    }
    value
}

fn parse_state(value: Value, options: &QueueOptions) -> Result<(Vec<QueueItem>, bool), String> {
    let corrupt = || "Factory queue state is corrupt".to_string();
    let root = value.as_object().ok_or_else(corrupt)?;
    exact_keys(root, &["version", "settings", "items"]).map_err(|_| corrupt())?;
    if root.get("version").and_then(Value::as_u64) != Some(VERSION) {
        return Err(corrupt());
    }
    let settings = root
        .get("settings")
        .and_then(Value::as_object)
        .ok_or_else(corrupt)?;
    exact_keys(
        settings,
        &[
            "maxConcurrentWorkers",
            "leaseMs",
            "maxAttempts",
            "retryDelayMs",
        ],
    )
    .map_err(|_| corrupt())?;
    let max_workers = settings
        .get("maxConcurrentWorkers")
        .and_then(Value::as_u64)
        .ok_or_else(corrupt)?;
    let lease_ms = settings
        .get("leaseMs")
        .and_then(Value::as_u64)
        .ok_or_else(corrupt)?;
    let max_attempts = settings
        .get("maxAttempts")
        .and_then(Value::as_u64)
        .ok_or_else(corrupt)?;
    settings
        .get("retryDelayMs")
        .and_then(Value::as_u64)
        .ok_or_else(corrupt)?;
    if max_workers == 0 || lease_ms == 0 || max_attempts == 0 {
        return Err(corrupt());
    }
    if settings
        != settings_value(options)
            .as_object()
            .expect("settings object")
    {
        return Err("Factory queue options do not match the persisted queue configuration".into());
    }
    let values = root
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(corrupt)?;
    if values.len() > MAX_QUEUE_ITEMS {
        return Err(corrupt());
    }
    let items = values
        .iter()
        .map(parse_item)
        .collect::<Result<Vec<_>, _>>()?;
    Ok((items, true))
}

fn exact_keys(map: &Map<String, Value>, keys: &[&str]) -> Result<(), ()> {
    if map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)) {
        Ok(())
    } else {
        Err(())
    }
}
fn parse_item(value: &Value) -> Result<QueueItem, String> {
    let corrupt = || "Factory queue state is corrupt".to_string();
    let map = value.as_object().ok_or_else(corrupt)?;
    let allowed = [
        "id",
        "workItemId",
        "idempotencyKey",
        "status",
        "attempts",
        "createdAt",
        "availableAt",
        "cancellationRequested",
        "lease",
    ];
    if map.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(corrupt());
    }
    exact_keys_without_lease(map, &allowed[..8]).map_err(|_| corrupt())?;
    let id = validate_uuid(map.get("id").and_then(Value::as_str).ok_or_else(corrupt)?)
        .map_err(|_| corrupt())?;
    let work_item_id = validate_uuid(
        map.get("workItemId")
            .and_then(Value::as_str)
            .ok_or_else(corrupt)?,
    )
    .map_err(|_| corrupt())?;
    let idempotency_key = map
        .get("idempotencyKey")
        .and_then(Value::as_str)
        .ok_or_else(corrupt)?
        .to_owned();
    if idempotency_key.is_empty() || idempotency_key.encode_utf16().count() > 500 {
        return Err(corrupt());
    }
    let status = QueueStatus::parse(
        map.get("status")
            .and_then(Value::as_str)
            .ok_or_else(corrupt)?,
    )
    .map_err(|_| corrupt())?;
    let attempts = map
        .get("attempts")
        .and_then(Value::as_u64)
        .ok_or_else(corrupt)?;
    let created_at = map
        .get("createdAt")
        .and_then(Value::as_str)
        .ok_or_else(corrupt)?
        .to_owned();
    let available_at = map
        .get("availableAt")
        .and_then(Value::as_str)
        .ok_or_else(corrupt)?
        .to_owned();
    parse_time(&created_at).map_err(|_| corrupt())?;
    parse_time(&available_at).map_err(|_| corrupt())?;
    let cancellation_requested = map
        .get("cancellationRequested")
        .and_then(Value::as_bool)
        .ok_or_else(corrupt)?;
    let lease = map.get("lease").map(parse_lease).transpose()?;
    Ok(QueueItem {
        id,
        work_item_id,
        idempotency_key,
        status,
        attempts,
        created_at,
        available_at,
        cancellation_requested,
        lease,
    })
}
fn exact_keys_without_lease(map: &Map<String, Value>, required: &[&str]) -> Result<(), ()> {
    if required.iter().all(|key| map.contains_key(*key)) {
        Ok(())
    } else {
        Err(())
    }
}
fn parse_lease(value: &Value) -> Result<QueueLease, String> {
    let corrupt = || "Factory queue state is corrupt".to_string();
    let map = value.as_object().ok_or_else(corrupt)?;
    exact_keys(map, &["workerId", "token", "expiresAt"]).map_err(|_| corrupt())?;
    let worker_id = map
        .get("workerId")
        .and_then(Value::as_str)
        .ok_or_else(corrupt)?
        .to_owned();
    if worker_id.is_empty() || worker_id.encode_utf16().count() > 200 {
        return Err(corrupt());
    }
    let token = validate_uuid(
        map.get("token")
            .and_then(Value::as_str)
            .ok_or_else(corrupt)?,
    )
    .map_err(|_| corrupt())?;
    let expires_at = map
        .get("expiresAt")
        .and_then(Value::as_str)
        .ok_or_else(corrupt)?
        .to_owned();
    parse_time(&expires_at).map_err(|_| corrupt())?;
    Ok(QueueLease {
        worker_id,
        token,
        expires_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicI64, Ordering};

    struct Fixture {
        directory: tempfile::TempDir,
        queue: WorkflowQueue,
        millis: Arc<AtomicI64>,
    }
    fn fixture(options: QueueOptions) -> Fixture {
        let directory = tempfile::tempdir().unwrap();
        let millis = Arc::new(AtomicI64::new(1_795_564_800_000));
        let clock_value = millis.clone();
        let clock = Arc::new(move || {
            DateTime::from_timestamp_millis(clock_value.load(Ordering::SeqCst)).unwrap()
        });
        let mut options = options;
        options.file_path = Some(directory.path().join("queue.json"));
        let queue = WorkflowQueue::open_with_clock(options, clock).unwrap();
        Fixture {
            directory,
            queue,
            millis,
        }
    }
    fn input_id() -> String {
        Uuid::new_v4().to_string()
    }
    fn options() -> QueueOptions {
        QueueOptions::default()
    }

    #[test]
    fn idempotency_and_concurrency_limit() {
        let fixture = fixture(QueueOptions {
            max_concurrent_workers: 1,
            ..options()
        });
        let id = input_id();
        let first = fixture.queue.enqueue(&id, " key ").unwrap();
        let duplicate = fixture.queue.enqueue(&id, "key").unwrap();
        assert!(first.accepted);
        assert!(!duplicate.accepted);
        assert_eq!(first.item.id, duplicate.item.id);
        assert!(fixture.queue.enqueue(&input_id(), "key").is_err());
        fixture.queue.enqueue(&input_id(), "other").unwrap();
        assert!(fixture.queue.claim("worker-a").unwrap().is_some());
        assert!(fixture.queue.claim("worker-b").unwrap().is_none());
    }

    #[test]
    fn lease_ownership_expiry_and_recovery() {
        let fixture = fixture(QueueOptions {
            lease_ms: 1_000,
            max_attempts: 2,
            ..options()
        });
        let item = fixture.queue.enqueue(&input_id(), "expiry").unwrap().item;
        let first = fixture.queue.claim("worker-a").unwrap().unwrap();
        let first_token = first.lease.as_ref().unwrap().token.clone();
        fixture.millis.fetch_add(500, Ordering::SeqCst);
        let extended = fixture.queue.heartbeat(&first.id, &first_token).unwrap();
        assert!(parse_time(&extended.lease.unwrap().expires_at).unwrap() > (fixture.queue.clock)());
        fixture.millis.fetch_add(1_001, Ordering::SeqCst);
        let second = fixture.queue.claim("worker-b").unwrap().unwrap();
        assert_eq!(second.id, item.id);
        assert_eq!(second.attempts, 2);
        assert_ne!(second.lease.as_ref().unwrap().token, first_token);
        assert!(fixture.queue.complete(&first.id, &first_token).is_err());
    }

    #[test]
    fn retry_and_cancellation_transitions() {
        let fixture = fixture(QueueOptions {
            lease_ms: 1_000,
            retry_delay_ms: 500,
            max_attempts: 2,
            ..options()
        });
        let queued = fixture
            .queue
            .enqueue(&input_id(), "queued-cancel")
            .unwrap()
            .item;
        assert_eq!(
            fixture.queue.cancel(&queued.id).unwrap().status,
            QueueStatus::Cancelled
        );
        let retry_id = fixture.queue.enqueue(&input_id(), "retry").unwrap().item.id;
        let first = fixture.queue.claim("worker").unwrap().unwrap();
        assert_eq!(first.id, retry_id);
        let token = first.lease.as_ref().unwrap().token.clone();
        let failed = fixture.queue.fail(&first.id, &token, true).unwrap();
        assert_eq!(failed.status, QueueStatus::Queued);
        assert!(fixture.queue.claim("worker").unwrap().is_none());
        fixture.millis.fetch_add(500, Ordering::SeqCst);
        let second = fixture.queue.claim("worker").unwrap().unwrap();
        let second_token = second.lease.as_ref().unwrap().token.clone();
        assert_eq!(
            fixture
                .queue
                .fail(&second.id, &second_token, true)
                .unwrap()
                .status,
            QueueStatus::Failed
        );
        let running_id = fixture
            .queue
            .enqueue(&input_id(), "running-cancel")
            .unwrap()
            .item
            .id;
        let running = fixture.queue.claim("worker").unwrap().unwrap();
        assert_eq!(running.id, running_id);
        let running_token = running.lease.as_ref().unwrap().token.clone();
        let requested = fixture.queue.cancel(&running.id).unwrap();
        assert!(requested.cancellation_requested);
        assert_eq!(
            fixture
                .queue
                .complete(&running.id, &running_token)
                .unwrap()
                .status,
            QueueStatus::Cancelled
        );
    }

    #[test]
    fn rejects_corruption_configuration_mismatch_and_size_limits() {
        let fixture = fixture(options());
        fixture.queue.enqueue(&input_id(), "first").unwrap();
        let mismatch = WorkflowQueue::open(QueueOptions {
            file_path: Some(fixture.directory.path().join("queue.json")),
            max_concurrent_workers: 2,
            ..options()
        })
        .unwrap();
        assert!(
            mismatch
                .get(&input_id())
                .unwrap_err()
                .contains("persisted queue configuration")
        );
        let path = fixture.directory.path().join("queue.json");
        fs::write(&path, b"{broken").unwrap();
        assert!(fixture.queue.list().unwrap_err().contains("corrupt"));
        fs::write(&path, vec![b' '; MAX_QUEUE_BYTES + 1]).unwrap();
        assert!(fixture.queue.list().unwrap_err().contains("size limit"));
        assert!(
            WorkflowQueue::open(QueueOptions {
                max_concurrent_workers: 0,
                ..options()
            })
            .is_err()
        );
    }

    #[test]
    fn rejects_item_limit_and_preserves_private_unix_file_mode() {
        let fixture = fixture(options());
        let mut items = Vec::with_capacity(MAX_QUEUE_ITEMS);
        let now = format_time((fixture.queue.clock)());
        for _ in 0..MAX_QUEUE_ITEMS {
            items.push(QueueItem {
                id: Uuid::new_v4().to_string(),
                work_item_id: input_id(),
                idempotency_key: Uuid::new_v4().to_string(),
                status: QueueStatus::Queued,
                attempts: 0,
                created_at: now.clone(),
                available_at: now.clone(),
                cancellation_requested: false,
                lease: None,
            });
        }
        fixture.queue.save_state(&items).unwrap();
        assert!(
            fixture
                .queue
                .enqueue(&input_id(), "overflow")
                .unwrap_err()
                .contains("item limit")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(fixture.directory.path().join("queue.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }
}
