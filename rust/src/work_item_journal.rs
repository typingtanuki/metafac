//! Durable, bounded JSONL event journal for workflow work items.

use serde_json::{Map, Value};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_JOURNAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_EVENT_BYTES: usize = 16 * 1024;
const MAX_JOURNAL_EVENTS: usize = 100_000;
const MAX_VALUE_DEPTH: usize = 8;
const MAX_OBJECT_ENTRIES: usize = 256;
const MAX_STRING_LENGTH: usize = 4_096;
const EVENT_TYPES: [&str; 5] = [
    "stage.transition",
    "tool.invocation",
    "evidence.reference",
    "approval.requested",
    "approval.decided",
];

static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkItemRunEventType {
    StageTransition,
    ToolInvocation,
    EvidenceReference,
    ApprovalRequested,
    ApprovalDecided,
}

impl WorkItemRunEventType {
    fn as_str(self) -> &'static str {
        match self {
            Self::StageTransition => EVENT_TYPES[0],
            Self::ToolInvocation => EVENT_TYPES[1],
            Self::EvidenceReference => EVENT_TYPES[2],
            Self::ApprovalRequested => EVENT_TYPES[3],
            Self::ApprovalDecided => EVENT_TYPES[4],
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WorkItemRunEvent {
    pub version: u8,
    pub id: String,
    pub work_item_id: String,
    pub sequence: u64,
    pub occurred_at: String,
    pub event_type: WorkItemRunEventType,
    pub payload: Map<String, Value>,
}

#[derive(Debug)]
pub struct JournalError(String);

impl JournalError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl fmt::Display for JournalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for JournalError {}

/// Appends a bounded, redacted event to the configured per-work-item journal.
pub fn append_work_item_run_event(
    work_item_id: &str,
    event_type: WorkItemRunEventType,
    payload: Map<String, Value>,
) -> Result<WorkItemRunEvent, JournalError> {
    let directory = journal_directory()?;
    append_in_directory(&directory, work_item_id, event_type, payload)
}

/// Reads and validates all journal events in append order.
pub fn read_work_item_run_events(
    work_item_id: &str,
) -> Result<Vec<WorkItemRunEvent>, JournalError> {
    let directory = journal_directory()?;
    read_in_directory(&directory, work_item_id)
}

fn journal_directory() -> Result<PathBuf, JournalError> {
    let configured = std::env::var_os("SOFTWARE_FACTORY_RUN_JOURNAL_DIR").map(PathBuf::from);
    let directory = if let Some(directory) = configured {
        directory
    } else {
        let home = if cfg!(windows) {
            std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
        } else {
            std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
        }
        .map(PathBuf::from)
        .ok_or_else(|| JournalError::new("Could not determine the user's home directory"))?;
        home.join(".software-factory").join("run-journal")
    };
    if directory.is_absolute() {
        Ok(directory)
    } else {
        std::env::current_dir()
            .map(|current| current.join(directory))
            .map_err(|error| {
                JournalError::new(format!("Could not resolve run-journal directory: {error}"))
            })
    }
}

fn lock_journal() -> Result<MutexGuard<'static, ()>, JournalError> {
    JOURNAL_LOCK
        .lock()
        .map_err(|_| JournalError::new("Run journal lock was poisoned"))
}

fn path_for(directory: &Path, work_item_id: &str) -> Result<PathBuf, JournalError> {
    if !is_uuid(work_item_id) {
        return Err(JournalError::new("Invalid work-item UUID"));
    }
    Ok(directory.join(format!("{work_item_id}.jsonl")))
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36
        || bytes[8] != b'-'
        || bytes[13] != b'-'
        || bytes[18] != b'-'
        || bytes[23] != b'-'
    {
        return false;
    }
    for (index, byte) in bytes.iter().enumerate() {
        if [8, 13, 18, 23].contains(&index) {
            continue;
        }
        if !byte.is_ascii_hexdigit() {
            return false;
        }
    }
    matches!(bytes[14].to_ascii_lowercase(), b'1'..=b'8')
        && matches!(bytes[19].to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
}

fn append_in_directory(
    directory: &Path,
    work_item_id: &str,
    event_type: WorkItemRunEventType,
    payload: Map<String, Value>,
) -> Result<WorkItemRunEvent, JournalError> {
    let path = path_for(directory, work_item_id)?;
    let _guard = lock_journal()?;
    let (sequence, bytes) = current_position(&path, work_item_id)?;
    if sequence >= MAX_JOURNAL_EVENTS as u64 {
        return Err(JournalError::new("Run journal event-count limit reached"));
    }
    let payload = sanitize_object(payload)?;
    let event = WorkItemRunEvent {
        version: 1,
        id: new_uuid()?,
        work_item_id: work_item_id.to_owned(),
        sequence: sequence + 1,
        occurred_at: iso_timestamp(),
        event_type,
        payload,
    };
    let mut line = serde_json::to_vec(&event_to_value(&event)).map_err(|error| {
        JournalError::new(format!("Could not serialize run-journal event: {error}"))
    })?;
    line.push(b'\n');
    if line.len() > MAX_EVENT_BYTES {
        return Err(JournalError::new(
            "Run-journal event exceeds the per-event size limit",
        ));
    }
    if bytes + line.len() as u64 > MAX_JOURNAL_BYTES {
        return Err(JournalError::new("Run journal byte limit reached"));
    }
    create_journal_directory(directory)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    set_file_mode(&mut options);
    let mut file = options
        .open(&path)
        .map_err(|error| JournalError::new(format!("Could not open run journal: {error}")))?;
    file.write_all(&line)
        .and_then(|()| file.sync_all())
        .map_err(|error| {
            JournalError::new(format!(
                "Could not durably append run-journal event: {error}"
            ))
        })?;
    Ok(event)
}

fn current_position(path: &Path, work_item_id: &str) -> Result<(u64, u64), JournalError> {
    match read_validated(path, work_item_id) {
        Ok(events) => {
            let bytes = fs::metadata(path)
                .map_err(|error| {
                    JournalError::new(format!("Could not inspect run journal: {error}"))
                })?
                .len();
            Ok((events.len() as u64, bytes))
        }
        Err(error) if is_not_found(&error) => Ok((0, 0)),
        Err(error) => Err(error),
    }
}

fn read_in_directory(
    directory: &Path,
    work_item_id: &str,
) -> Result<Vec<WorkItemRunEvent>, JournalError> {
    let path = path_for(directory, work_item_id)?;
    let _guard = lock_journal()?;
    match read_validated(&path, work_item_id) {
        Ok(events) => Ok(events),
        Err(error) if is_not_found(&error) => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

fn is_not_found(error: &JournalError) -> bool {
    error.0.starts_with("RUN_JOURNAL_NOT_FOUND:")
}

fn read_validated(path: &Path, work_item_id: &str) -> Result<Vec<WorkItemRunEvent>, JournalError> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(JournalError::new(format!("RUN_JOURNAL_NOT_FOUND:{error}")));
        }
        Err(error) => {
            return Err(JournalError::new(format!(
                "Could not open run journal: {error}"
            )));
        }
    };
    let size = file
        .metadata()
        .map_err(|error| JournalError::new(format!("Could not inspect run journal: {error}")))?
        .len();
    if size > MAX_JOURNAL_BYTES {
        return Err(JournalError::new("Run journal exceeds the size limit"));
    }
    let mut contents = Vec::with_capacity(size as usize);
    file.read_to_end(&mut contents)
        .map_err(|error| JournalError::new(format!("Could not read run journal: {error}")))?;
    if contents.len() as u64 > MAX_JOURNAL_BYTES {
        return Err(JournalError::new("Run journal exceeds the size limit"));
    }
    if !contents.is_empty() && !contents.ends_with(b"\n") {
        return Err(JournalError::new(
            "Run journal ends with an incomplete event",
        ));
    }
    let records: Vec<&[u8]> = if contents.is_empty() {
        Vec::new()
    } else {
        contents[..contents.len() - 1]
            .split(|byte| *byte == b'\n')
            .collect()
    };
    if records.len() > MAX_JOURNAL_EVENTS {
        return Err(JournalError::new(
            "Run journal exceeds the event-count limit",
        ));
    }
    let mut events = Vec::with_capacity(records.len());
    for (index, line) in records.iter().enumerate() {
        if line.len() > MAX_EVENT_BYTES {
            return Err(JournalError::new(format!(
                "Run-journal event {} exceeds the size limit",
                index + 1
            )));
        }
        let value: Value = serde_json::from_slice(line).map_err(|error| {
            JournalError::new(format!(
                "Run-journal event {} is invalid JSON: {error}",
                index + 1
            ))
        })?;
        let event = event_from_value(value)?;
        if event.work_item_id != work_item_id || event.sequence != index as u64 + 1 {
            return Err(JournalError::new(format!(
                "Run journal event {} has invalid item identity or ordering",
                index + 1
            )));
        }
        events.push(event);
    }
    Ok(events)
}

fn event_from_value(value: Value) -> Result<WorkItemRunEvent, JournalError> {
    let object = value
        .as_object()
        .ok_or_else(|| JournalError::new("Run-journal event must be an object"))?;
    const FIELDS: [&str; 7] = [
        "version",
        "id",
        "workItemId",
        "sequence",
        "occurredAt",
        "type",
        "payload",
    ];
    if object.len() != FIELDS.len() || object.keys().any(|key| !FIELDS.contains(&key.as_str())) {
        return Err(JournalError::new("Run-journal event has an invalid schema"));
    }
    let version = object.get("version").and_then(Value::as_u64);
    let id = object.get("id").and_then(Value::as_str);
    let work_item_id = object.get("workItemId").and_then(Value::as_str);
    let sequence = object.get("sequence").and_then(Value::as_u64);
    let occurred_at = object.get("occurredAt").and_then(Value::as_str);
    let event_type = object.get("type").and_then(Value::as_str);
    let payload = object.get("payload").and_then(Value::as_object);
    let (
        Some(1),
        Some(id),
        Some(work_item_id),
        Some(sequence),
        Some(occurred_at),
        Some(event_type),
        Some(payload),
    ) = (
        version,
        id,
        work_item_id,
        sequence,
        occurred_at,
        event_type,
        payload,
    )
    else {
        return Err(JournalError::new("Run-journal event has an invalid schema"));
    };
    if !is_uuid(id) || !is_uuid(work_item_id) || sequence == 0 || !is_iso_datetime(occurred_at) {
        return Err(JournalError::new("Run-journal event has an invalid schema"));
    }
    let event_type = parse_event_type(event_type)
        .ok_or_else(|| JournalError::new("Run-journal event has an invalid type"))?;
    Ok(WorkItemRunEvent {
        version: 1,
        id: id.to_owned(),
        work_item_id: work_item_id.to_owned(),
        sequence,
        occurred_at: occurred_at.to_owned(),
        event_type,
        payload: payload.clone(),
    })
}

fn parse_event_type(value: &str) -> Option<WorkItemRunEventType> {
    match value {
        "stage.transition" => Some(WorkItemRunEventType::StageTransition),
        "tool.invocation" => Some(WorkItemRunEventType::ToolInvocation),
        "evidence.reference" => Some(WorkItemRunEventType::EvidenceReference),
        "approval.requested" => Some(WorkItemRunEventType::ApprovalRequested),
        "approval.decided" => Some(WorkItemRunEventType::ApprovalDecided),
        _ => None,
    }
}

fn event_to_value(event: &WorkItemRunEvent) -> Value {
    let mut object = Map::new();
    object.insert("version".into(), Value::from(event.version));
    object.insert("id".into(), Value::String(event.id.clone()));
    object.insert(
        "workItemId".into(),
        Value::String(event.work_item_id.clone()),
    );
    object.insert("sequence".into(), Value::from(event.sequence));
    object.insert(
        "occurredAt".into(),
        Value::String(event.occurred_at.clone()),
    );
    object.insert(
        "type".into(),
        Value::String(event.event_type.as_str().into()),
    );
    object.insert("payload".into(), Value::Object(event.payload.clone()));
    Value::Object(object)
}

fn sanitize_object(payload: Map<String, Value>) -> Result<Map<String, Value>, JournalError> {
    if payload.len() > MAX_OBJECT_ENTRIES {
        return Err(JournalError::new(
            "Run-journal payload collection exceeds the entry limit",
        ));
    }
    let mut sanitized = Map::new();
    for (key, value) in payload {
        if utf16_len(&key) > 128 {
            return Err(JournalError::new(
                "Run-journal payload key exceeds the size limit",
            ));
        }
        let result = if is_sensitive_key(&key) {
            Value::String("[REDACTED]".into())
        } else {
            sanitize_value(value, 1)?
        };
        sanitized.insert(key, result);
    }
    Ok(sanitized)
}

fn sanitize_value(value: Value, depth: usize) -> Result<Value, JournalError> {
    if depth > MAX_VALUE_DEPTH {
        return Err(JournalError::new(
            "Run-journal payload exceeds the maximum nesting depth",
        ));
    }
    match value {
        Value::Null | Value::Bool(_) => Ok(value),
        Value::Number(number)
            if number.is_f64() && !number.as_f64().is_some_and(f64::is_finite) =>
        {
            Err(JournalError::new(
                "Run-journal payload numbers must be finite",
            ))
        }
        Value::Number(number) => Ok(Value::Number(number)),
        Value::String(value) if utf16_len(&value) > MAX_STRING_LENGTH => Err(JournalError::new(
            "Run-journal payload string exceeds the size limit",
        )),
        Value::String(value) => Ok(Value::String(value)),
        Value::Array(values) => {
            if values.len() > MAX_OBJECT_ENTRIES {
                return Err(JournalError::new(
                    "Run-journal payload collection exceeds the entry limit",
                ));
            }
            values
                .into_iter()
                .map(|entry| sanitize_value(entry, depth + 1))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array)
        }
        Value::Object(values) => {
            if values.len() > MAX_OBJECT_ENTRIES {
                return Err(JournalError::new(
                    "Run-journal payload collection exceeds the entry limit",
                ));
            }
            let mut sanitized = Map::new();
            for (key, value) in values {
                if utf16_len(&key) > 128 {
                    return Err(JournalError::new(
                        "Run-journal payload key exceeds the size limit",
                    ));
                }
                let result = if is_sensitive_key(&key) {
                    Value::String("[REDACTED]".into())
                } else {
                    sanitize_value(value, depth + 1)?
                };
                sanitized.insert(key, result);
            }
            Ok(Value::Object(sanitized))
        }
    }
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn is_sensitive_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    [
        "secret",
        "token",
        "password",
        "credential",
        "authorization",
        "auth",
        "cookie",
    ]
    .iter()
    .any(|needle| key.contains(needle))
        || key.contains("privatekey")
        || key.contains("private_key")
        || key.contains("private-key")
        || key.contains("apikey")
        || key.contains("api_key")
        || key.contains("api-key")
}

fn is_iso_datetime(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || !value.ends_with('Z')
        || !bytes[..19]
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7 | 10 | 13 | 16) || byte.is_ascii_digit())
    {
        return false;
    }
    let fraction = &value[19..value.len() - 1];
    if !fraction.is_empty()
        && (!fraction.starts_with('.')
            || fraction.len() == 1
            || !fraction[1..].bytes().all(|byte| byte.is_ascii_digit()))
    {
        return false;
    }
    let parse = |range: std::ops::Range<usize>| value[range].parse::<u32>().ok();
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse(0..4),
        parse(5..7),
        parse(8..10),
        parse(11..13),
        parse(14..16),
        parse(17..19),
    ) else {
        return false;
    };
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    day > 0 && day <= days_in_month && hour < 24 && minute < 60 && second < 60
}

fn new_uuid() -> Result<String, JournalError> {
    let mut bytes = [0_u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut bytes))
        .map_err(|error| JournalError::new(format!("Could not generate event UUID: {error}")))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    ))
}

fn iso_timestamp() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock is after the Unix epoch");
    let seconds = elapsed.as_secs();
    let days = (seconds / 86_400) as i64;
    let seconds_of_day = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        seconds_of_day / 3_600,
        (seconds_of_day / 60) % 60,
        seconds_of_day % 60,
        elapsed.subsec_millis()
    )
}

fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    (year, month, day)
}

#[cfg(unix)]
fn create_journal_directory(directory: &Path) -> Result<(), JournalError> {
    use std::os::unix::fs::DirBuilderExt;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder.create(directory).map_err(|error| {
        JournalError::new(format!("Could not create run-journal directory: {error}"))
    })
}

#[cfg(not(unix))]
fn create_journal_directory(directory: &Path) -> Result<(), JournalError> {
    fs::create_dir_all(directory).map_err(|error| {
        JournalError::new(format!("Could not create run-journal directory: {error}"))
    })
}

#[cfg(unix)]
fn set_file_mode(options: &mut OpenOptions) {
    use std::os::unix::fs::OpenOptionsExt;
    options.mode(0o600);
}

#[cfg(not(unix))]
fn set_file_mode(_options: &mut OpenOptions) {}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Number;
    use std::thread;

    const ITEM_ID: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn empty_payload() -> Map<String, Value> {
        Map::new()
    }

    #[test]
    fn preserves_append_order_under_concurrent_calls() {
        let directory = tempfile::tempdir().unwrap();
        let mut workers = Vec::new();
        for _ in 0..12 {
            let path = directory.path().to_path_buf();
            workers.push(thread::spawn(move || {
                append_in_directory(
                    &path,
                    ITEM_ID,
                    WorkItemRunEventType::StageTransition,
                    empty_payload(),
                )
                .unwrap()
            }));
        }
        let mut sequences: Vec<u64> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap().sequence)
            .collect();
        sequences.sort_unstable();
        assert_eq!(sequences, (1..=12).collect::<Vec<_>>());
        let events = read_in_directory(directory.path(), ITEM_ID).unwrap();
        assert_eq!(
            events
                .iter()
                .map(|event| event.sequence)
                .collect::<Vec<_>>(),
            sequences
        );
    }

    #[test]
    fn redacts_recursively_and_enforces_payload_limits() {
        let directory = tempfile::tempdir().unwrap();
        let mut payload = empty_payload();
        payload.insert(
            "safe".into(),
            serde_json::json!({"apiKey": "hidden", "nested": [{"password": "hidden"}]}),
        );
        let event = append_in_directory(
            directory.path(),
            ITEM_ID,
            WorkItemRunEventType::ApprovalRequested,
            payload,
        )
        .unwrap();
        assert_eq!(event.payload["safe"]["apiKey"], "[REDACTED]");
        assert_eq!(event.payload["safe"]["nested"][0]["password"], "[REDACTED]");

        let mut too_deep = empty_payload();
        too_deep.insert("x".into(), serde_json::json!([[[[[[[[[0]]]]]]]]]));
        assert!(
            append_in_directory(
                directory.path(),
                ITEM_ID,
                WorkItemRunEventType::ApprovalDecided,
                too_deep
            )
            .is_err()
        );
        let mut too_long = empty_payload();
        too_long.insert("x".into(), Value::String("x".repeat(MAX_STRING_LENGTH + 1)));
        assert!(
            append_in_directory(
                directory.path(),
                ITEM_ID,
                WorkItemRunEventType::ApprovalDecided,
                too_long
            )
            .is_err()
        );
        let mut too_many = empty_payload();
        for index in 0..=MAX_OBJECT_ENTRIES {
            too_many.insert(format!("key{index}"), Value::Null);
        }
        assert!(
            append_in_directory(
                directory.path(),
                ITEM_ID,
                WorkItemRunEventType::ApprovalDecided,
                too_many
            )
            .is_err()
        );
        let mut too_large = empty_payload();
        too_large.insert("x".into(), Value::String("x".repeat(MAX_EVENT_BYTES)));
        assert!(
            append_in_directory(
                directory.path(),
                ITEM_ID,
                WorkItemRunEventType::ApprovalDecided,
                too_large
            )
            .is_err()
        );
    }

    #[test]
    fn rejects_invalid_ids_and_event_types_before_writing() {
        let directory = tempfile::tempdir().unwrap();
        assert!(
            append_in_directory(
                directory.path(),
                "not-a-uuid",
                WorkItemRunEventType::StageTransition,
                empty_payload()
            )
            .is_err()
        );
        assert!(read_in_directory(directory.path(), "not-a-uuid").is_err());
        assert!(parse_event_type("unknown.event").is_none());
        assert!(!directory.path().join(format!("{ITEM_ID}.jsonl")).exists());
    }

    #[test]
    fn rejects_malformed_and_corrupt_records() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(format!("{ITEM_ID}.jsonl"));
        fs::write(&path, b"{not-json}\n").unwrap();
        assert!(read_in_directory(directory.path(), ITEM_ID).is_err());
        fs::write(&path, b"{}").unwrap();
        assert!(read_in_directory(directory.path(), ITEM_ID).is_err());

        let mut payload = empty_payload();
        let first = append_in_directory(
            directory.path(),
            ITEM_ID,
            WorkItemRunEventType::StageTransition,
            payload.clone(),
        );
        assert!(first.is_err());
        payload.insert("ok".into(), Value::Bool(true));
        fs::write(&path, b"").unwrap();
        append_in_directory(
            directory.path(),
            ITEM_ID,
            WorkItemRunEventType::StageTransition,
            payload,
        )
        .unwrap();
        let contents = fs::read_to_string(&path).unwrap();
        let mut value: Value = serde_json::from_str(contents.trim()).unwrap();
        value["sequence"] = Number::from(2).into();
        fs::write(&path, format!("{}\n", value)).unwrap();
        assert!(read_in_directory(directory.path(), ITEM_ID).is_err());
    }
}
