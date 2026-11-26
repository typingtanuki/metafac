//! Deterministic age-based cleanup planning with active and release-evidence protections.

use chrono::{DateTime, Utc};
use std::collections::{BTreeMap, HashSet};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RetainedArtifact {
    pub id: String,
    pub created_at: String,
    pub active: bool,
    pub required_for_release: bool,
    pub referenced_by_active_run: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactRetentionPolicy {
    pub retention_ms: u64,
    pub now: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RetentionReason {
    NotExpired,
    Active,
    ReleaseEvidence,
    ActiveReference,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactCleanupPlan {
    pub eligible_artifact_ids: Vec<String>,
    pub retained: BTreeMap<String, RetentionReason>,
}

fn timestamp_millis(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|timestamp| timestamp.timestamp_millis())
}

/// Plans cleanup without performing deletion; protected artifacts are always retained.
pub fn plan_artifact_cleanup(
    artifacts: &[RetainedArtifact],
    policy: &ArtifactRetentionPolicy,
) -> Result<ArtifactCleanupPlan, String> {
    if policy.retention_ms > MAX_SAFE_INTEGER {
        return Err("Artifact retentionMs must be a non-negative safe integer".into());
    }
    let now_millis = match &policy.now {
        Some(value) => timestamp_millis(value)
            .ok_or_else(|| "Artifact cleanup time must be a valid timestamp".to_owned())?,
        None => Utc::now().timestamp_millis(),
    };
    let mut seen = HashSet::with_capacity(artifacts.len());
    let mut eligible_artifact_ids = Vec::new();
    let mut retained = BTreeMap::new();
    for artifact in artifacts {
        if artifact.id.trim().is_empty() || !seen.insert(artifact.id.as_str()) {
            return Err("Artifact IDs must be non-empty and unique".into());
        }
        let created_millis = timestamp_millis(&artifact.created_at)
            .ok_or_else(|| "Artifact has an invalid creation time".to_owned())?;
        if created_millis > now_millis {
            return Err("Artifact has an invalid creation time".into());
        }
        let protected_reason = if artifact.active {
            Some(RetentionReason::Active)
        } else if artifact.referenced_by_active_run {
            Some(RetentionReason::ActiveReference)
        } else if artifact.required_for_release {
            Some(RetentionReason::ReleaseEvidence)
        } else {
            None
        };
        if let Some(reason) = protected_reason {
            retained.insert(artifact.id.clone(), reason);
        } else {
            let age_millis = (now_millis as i128) - (created_millis as i128);
            if age_millis < i128::from(policy.retention_ms) {
                retained.insert(artifact.id.clone(), RetentionReason::NotExpired);
            } else {
                eligible_artifact_ids.push(artifact.id.clone());
            }
        }
    }
    Ok(ArtifactCleanupPlan {
        eligible_artifact_ids,
        retained,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn artifact(id: &str, created_at: &str) -> RetainedArtifact {
        RetainedArtifact {
            id: id.into(),
            created_at: created_at.into(),
            active: false,
            required_for_release: false,
            referenced_by_active_run: false,
        }
    }

    fn policy(retention_ms: u64) -> ArtifactRetentionPolicy {
        ArtifactRetentionPolicy {
            retention_ms,
            now: Some("2026-11-20T00:00:00.000Z".into()),
        }
    }

    #[test]
    fn retains_active_release_and_referenced_artifacts_and_expires_only_unprotected() {
        let mut active = artifact("active", "2026-11-01T00:00:00.000Z");
        active.active = true;
        active.required_for_release = true;
        let mut referenced = artifact("referenced", "2026-11-01T00:00:00.000Z");
        referenced.referenced_by_active_run = true;
        referenced.required_for_release = true;
        let mut release = artifact("release", "2026-11-01T00:00:00.000Z");
        release.required_for_release = true;
        let plan = plan_artifact_cleanup(
            &[
                artifact("expired", "2026-11-01T00:00:00.000Z"),
                active,
                release,
                referenced,
                artifact("young", "2026-11-20T00:00:00.000Z"),
            ],
            &policy(7 * 24 * 60 * 60 * 1000),
        )
        .unwrap();
        assert_eq!(plan.eligible_artifact_ids, vec![String::from("expired")]);
        assert_eq!(plan.retained["active"], RetentionReason::Active);
        assert_eq!(plan.retained["release"], RetentionReason::ReleaseEvidence);
        assert_eq!(
            plan.retained["referenced"],
            RetentionReason::ActiveReference
        );
        assert_eq!(plan.retained["young"], RetentionReason::NotExpired);
    }

    #[test]
    fn retention_boundary_is_expired_at_exactly_the_configured_age() {
        let plan = plan_artifact_cleanup(
            &[
                artifact("boundary", "2026-11-19T23:59:59.000Z"),
                artifact("one-ms-young", "2026-11-19T23:59:59.001Z"),
            ],
            &policy(1_000),
        )
        .unwrap();
        assert_eq!(plan.eligible_artifact_ids, vec![String::from("boundary")]);
        assert_eq!(plan.retained["one-ms-young"], RetentionReason::NotExpired);
    }

    #[test]
    fn rejects_duplicate_ids_invalid_or_future_times_and_unsafe_policy() {
        let duplicate = artifact("same", "2026-11-01T00:00:00Z");
        assert!(
            plan_artifact_cleanup(&[duplicate.clone(), duplicate], &policy(1))
                .unwrap_err()
                .contains("unique")
        );
        assert!(
            plan_artifact_cleanup(&[artifact("future", "2026-12-01T00:00:00Z")], &policy(1))
                .unwrap_err()
                .contains("creation time")
        );
        assert!(
            plan_artifact_cleanup(&[artifact("bad", "not a timestamp")], &policy(1))
                .unwrap_err()
                .contains("creation time")
        );
        assert!(
            plan_artifact_cleanup(&[], &policy(MAX_SAFE_INTEGER + 1))
                .unwrap_err()
                .contains("retentionMs")
        );
        let mut bad_now = policy(0);
        bad_now.now = Some("invalid".into());
        assert!(
            plan_artifact_cleanup(&[], &bad_now)
                .unwrap_err()
                .contains("cleanup time")
        );
    }
}
