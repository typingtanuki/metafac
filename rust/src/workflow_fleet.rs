//! Operator-oriented fleet view over durable work items and queue leases.

use crate::workflow_queue::{QueueItem, QueueStatus, WorkflowQueue};
use crate::workflow_work_items::{
    WorkItem, WorkItemApproval, WorkItemLookup, WorkItemSchemas, WorkItemStatus, WorkItemStore,
};
use chrono::{DateTime, Utc};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FactoryFleetStatus {
    Queued,
    Running,
    Blocked,
    Manual,
    Completed,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FactoryFleetEntry {
    pub work_item_id: String,
    pub queue_item_id: Option<String>,
    pub title: Option<String>,
    pub stage: Option<String>,
    pub status: FactoryFleetStatus,
    pub stale: bool,
    pub approval_ids: Vec<String>,
}

fn stale(job: Option<&QueueItem>, now: DateTime<Utc>) -> bool {
    job.is_some_and(|job| {
        job.status == QueueStatus::Running
            && job.lease.as_ref().is_some_and(|lease| {
                DateTime::parse_from_rfc3339(&lease.expires_at)
                    .is_ok_and(|expires| expires.with_timezone(&Utc) <= now)
            })
    })
}

fn pending_approval_ids(item: &WorkItem) -> Vec<String> {
    item.approvals
        .iter()
        .filter_map(|approval| match approval {
            WorkItemApproval::Pending { id, .. } => Some(id.clone()),
            _ => None,
        })
        .collect()
}

fn fleet_status(
    item: &WorkItem,
    job: Option<&QueueItem>,
    is_stale: bool,
    pending: bool,
) -> FactoryFleetStatus {
    if item.status == WorkItemStatus::Completed {
        FactoryFleetStatus::Completed
    } else if item.status == WorkItemStatus::Failed
        || job.is_some_and(|job| matches!(job.status, QueueStatus::Failed | QueueStatus::Cancelled))
    {
        FactoryFleetStatus::Blocked
    } else if item.status == WorkItemStatus::Paused || pending {
        FactoryFleetStatus::Manual
    } else if job.is_none()
        || is_stale
        || job.is_some_and(|job| job.status == QueueStatus::Succeeded)
    {
        FactoryFleetStatus::Unknown
    } else {
        match job.expect("queue item checked").status {
            QueueStatus::Queued => FactoryFleetStatus::Queued,
            QueueStatus::Running => FactoryFleetStatus::Running,
            QueueStatus::Succeeded | QueueStatus::Failed | QueueStatus::Cancelled => unreachable!(),
        }
    }
}

/// Reads work-item and queue records into a non-authoritative snapshot; it never mutates either store.
pub fn read_factory_fleet(
    queue: &WorkflowQueue,
    store: &WorkItemStore,
    schemas: &WorkItemSchemas,
    now: DateTime<Utc>,
) -> Result<Vec<FactoryFleetEntry>, String> {
    let queue_items = queue.list()?;
    let work_items = store.list(schemas).map_err(|error| error.to_string())?;
    let mut records = HashMap::<String, WorkItem>::new();
    for record in work_items {
        if let WorkItemLookup::Found(item) = record {
            records.insert(item.id.clone(), item);
        }
    }
    let mut queued_by_work = HashMap::<String, QueueItem>::new();
    for item in &queue_items {
        queued_by_work.insert(item.work_item_id.clone(), item.clone());
    }
    let mut entries = Vec::new();
    for item in records.values() {
        let job = queued_by_work.get(&item.id);
        let stale = stale(job, now);
        let approval_ids = pending_approval_ids(item);
        entries.push(FactoryFleetEntry {
            work_item_id: item.id.clone(),
            queue_item_id: job.map(|job| job.id.clone()),
            title: Some(item.title.clone()),
            stage: Some(item.stage.clone()),
            status: fleet_status(item, job, stale, !approval_ids.is_empty()),
            stale,
            approval_ids,
        });
    }
    for job in &queue_items {
        if records.contains_key(&job.work_item_id) {
            continue;
        }
        entries.push(FactoryFleetEntry {
            work_item_id: job.work_item_id.clone(),
            queue_item_id: Some(job.id.clone()),
            title: None,
            stage: None,
            status: FactoryFleetStatus::Unknown,
            stale: stale(Some(job), now),
            approval_ids: Vec::new(),
        });
    }
    entries.sort_by(|left, right| left.work_item_id.cmp(&right.work_item_id));
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::{FactoryFleetStatus, read_factory_fleet};
    use crate::workflow_queue::{QueueOptions, WorkflowQueue};
    use crate::workflow_work_items::{CreateWorkItem, WorkItemSchemas, WorkItemStore};
    use chrono::{DateTime, Utc};
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn fleet_is_a_diagnostic_projection_for_running_work_and_missing_records() {
        let directory = tempfile::tempdir().unwrap();
        let queue_clock: Arc<dyn Fn() -> DateTime<Utc> + Send + Sync> = Arc::new(|| {
            DateTime::parse_from_rfc3339("2025-01-01T00:00:00Z")
                .unwrap()
                .with_timezone(&Utc)
        });
        let queue = WorkflowQueue::open_with_clock(
            QueueOptions {
                file_path: Some(directory.path().join("queue.json")),
                ..QueueOptions::default()
            },
            queue_clock,
        )
        .unwrap();
        let store = WorkItemStore::new(directory.path().join("items"));
        let schemas = WorkItemSchemas::new(|value| {
            if value.get("task").is_some() {
                Ok(())
            } else {
                Err("task required".into())
            }
        });
        let item = store
            .create(
                CreateWorkItem {
                    id: Some("00000000-0000-4000-8000-000000000001".into()),
                    title: "Build".into(),
                    stage: "compile".into(),
                    inputs: json!({"task":"compile"}),
                },
                &schemas,
            )
            .unwrap();
        let queued = queue.enqueue(&item.id, "task-1").unwrap().item;
        let running = queue.claim("worker").unwrap().unwrap();
        let orphan = queue
            .enqueue("00000000-0000-4000-8000-000000000002", "orphan")
            .unwrap()
            .item;
        let now = DateTime::parse_from_rfc3339("2025-01-01T00:00:01Z")
            .unwrap()
            .with_timezone(&Utc);
        let entries = read_factory_fleet(&queue, &store, &schemas, now).unwrap();
        let item_entry = entries
            .iter()
            .find(|entry| entry.work_item_id == item.id)
            .unwrap();
        assert_eq!(item_entry.status, FactoryFleetStatus::Running);
        assert_eq!(
            item_entry.queue_item_id.as_deref(),
            Some(queued.id.as_str())
        );
        assert_ne!(running.id, orphan.id);
        let orphan_entry = entries
            .iter()
            .find(|entry| entry.work_item_id == orphan.work_item_id)
            .unwrap();
        assert_eq!(orphan_entry.status, FactoryFleetStatus::Unknown);
        assert!(orphan_entry.title.is_none());
    }
}
