//! Builds reviewer-facing evidence bound to a pull request and exact source fingerprint.

use url::Url;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CheckEvidence {
    pub name: String,
    pub status: CheckResultStatus,
    pub source_fingerprint: String,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckResultStatus {
    Passed,
    Failed,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactEvidence {
    pub name: String,
    pub digest: String,
    pub source_fingerprint: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewerEvidenceInput {
    pub pull_request_url: String,
    pub source_revision: String,
    pub source_fingerprint: String,
    pub checks: Vec<CheckEvidence>,
    pub expected_checks: Vec<String>,
    pub expected_artifacts: Vec<String>,
    pub artifacts: Vec<ArtifactEvidence>,
    pub failures: Vec<String>,
    pub unresolved_risks: Vec<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckEvidenceStatus {
    Passed,
    Failed,
    Missing,
    Stale,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewerCheck {
    pub name: String,
    pub status: CheckEvidenceStatus,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactEvidenceStatus {
    VerifiedReference,
    Missing,
    Stale,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewerArtifact {
    pub name: String,
    pub digest: Option<String>,
    pub status: ArtifactEvidenceStatus,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewerEvidenceBundle {
    pub pull_request_url: String,
    pub source_revision: String,
    pub source_fingerprint: String,
    pub checks: Vec<ReviewerCheck>,
    pub artifacts: Vec<ReviewerArtifact>,
    pub failures: Vec<String>,
    pub unresolved_risks: Vec<String>,
    pub markdown: String,
}

fn js_length(value: &str) -> usize {
    value.encode_utf16().count()
}

fn validate_name(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty() || js_length(value) > 200 {
        return Err(format!("{label} must contain 1 to 200 characters"));
    }
    Ok(())
}
fn validate_text_list(values: &[String], label: &str, limit: usize) -> Result<(), String> {
    if values.len() > limit {
        return Err(format!("{label} accepts at most {limit} entries"));
    }
    for value in values {
        if value.is_empty() || js_length(value) > 2_000 {
            return Err(format!("{label} entries must contain 1 to 2000 characters"));
        }
    }
    Ok(())
}
fn sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn valid_revision(value: &str) -> bool {
    [40, 64].contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn validate_url(value: &str) -> Result<(), String> {
    let url = Url::parse(value).map_err(|_| "Invalid URL".to_owned())?;
    if url.scheme() != "https" || url.host_str().is_none() {
        return Err("Pull request URL must use HTTPS".into());
    }
    Ok(())
}

pub fn create_reviewer_evidence_bundle(
    input: &ReviewerEvidenceInput,
) -> Result<ReviewerEvidenceBundle, String> {
    validate_url(&input.pull_request_url)?;
    if !valid_revision(&input.source_revision) {
        return Err(
            "Source revision must match pattern for a 40- or 64-character hexadecimal revision"
                .into(),
        );
    }
    if input.source_fingerprint.is_empty() || js_length(&input.source_fingerprint) > 500 {
        return Err("Source fingerprint must contain 1 to 500 characters".into());
    }
    if input.checks.len() > 200 || input.artifacts.len() > 200 {
        return Err("Checks and artifacts accept at most 200 entries".into());
    }
    for check in &input.checks {
        validate_name(&check.name, "Check name")?;
        if check.source_fingerprint.is_empty() || js_length(&check.source_fingerprint) > 500 {
            return Err("Check source fingerprint must contain 1 to 500 characters".into());
        }
    }
    for artifact in &input.artifacts {
        validate_name(&artifact.name, "Artifact name")?;
        if !sha256(&artifact.digest) {
            return Err(
                "Artifact digest must match a 64-character hexadecimal SHA-256 digest".into(),
            );
        }
        if artifact.source_fingerprint.is_empty() || js_length(&artifact.source_fingerprint) > 500 {
            return Err("Artifact source fingerprint must contain 1 to 500 characters".into());
        }
    }
    for name in input
        .expected_checks
        .iter()
        .chain(input.expected_artifacts.iter())
    {
        validate_name(name, "Expected item name")?;
    }
    if input.expected_checks.len() > 200 || input.expected_artifacts.len() > 200 {
        return Err("Expected checks and artifacts accept at most 200 entries".into());
    }
    validate_text_list(&input.failures, "Failures", 100)?;
    validate_text_list(&input.unresolved_risks, "Unresolved risks", 100)?;

    let checks = input
        .expected_checks
        .iter()
        .map(|name| {
            let check = input.checks.iter().rev().find(|check| check.name == *name);
            let status = match check {
                None => CheckEvidenceStatus::Missing,
                Some(check) if check.source_fingerprint != input.source_fingerprint => {
                    CheckEvidenceStatus::Stale
                }
                Some(check) => match check.status {
                    CheckResultStatus::Passed => CheckEvidenceStatus::Passed,
                    CheckResultStatus::Failed => CheckEvidenceStatus::Failed,
                },
            };
            ReviewerCheck {
                name: name.clone(),
                status,
            }
        })
        .collect::<Vec<_>>();
    let artifacts = input
        .expected_artifacts
        .iter()
        .map(|name| {
            let artifact = input
                .artifacts
                .iter()
                .rev()
                .find(|artifact| artifact.name == *name);
            let (digest, status) = match artifact {
                None => (None, ArtifactEvidenceStatus::Missing),
                Some(artifact) if artifact.source_fingerprint != input.source_fingerprint => {
                    (None, ArtifactEvidenceStatus::Stale)
                }
                Some(artifact) => (
                    Some(artifact.digest.clone()),
                    ArtifactEvidenceStatus::VerifiedReference,
                ),
            };
            ReviewerArtifact {
                name: name.clone(),
                digest,
                status,
            }
        })
        .collect::<Vec<_>>();
    let mut lines = vec![
        format!("# Reviewer evidence — {}", input.pull_request_url),
        String::new(),
        format!("Source revision: `{}`", input.source_revision),
        format!("Source fingerprint: `{}`", input.source_fingerprint),
        String::new(),
        "## Checks".into(),
    ];
    if checks.is_empty() {
        lines.push("- missing: no check evidence supplied".into());
    } else {
        for check in &checks {
            lines.push(format!(
                "- {}: {}",
                match check.status {
                    CheckEvidenceStatus::Passed => "passed",
                    CheckEvidenceStatus::Failed => "failed",
                    CheckEvidenceStatus::Missing => "missing",
                    CheckEvidenceStatus::Stale => "stale",
                },
                check.name
            ));
        }
    }
    lines.extend([String::new(), "## Artifacts".into()]);
    if artifacts.is_empty() {
        lines.push("- missing: no artifact evidence supplied".into());
    } else {
        for artifact in &artifacts {
            let status = match artifact.status {
                ArtifactEvidenceStatus::VerifiedReference => "verified-reference",
                ArtifactEvidenceStatus::Missing => "missing",
                ArtifactEvidenceStatus::Stale => "stale",
            };
            let digest = artifact
                .digest
                .as_ref()
                .map(|value| format!(" (sha256:{value})"))
                .unwrap_or_default();
            lines.push(format!("- {status}: {}{digest}", artifact.name));
        }
    }
    lines.extend([String::new(), "## Failures".into()]);
    if input.failures.is_empty() {
        lines.push("- none reported".into());
    } else {
        lines.extend(input.failures.iter().map(|value| format!("- {value}")));
    }
    lines.extend([String::new(), "## Unresolved risks".into()]);
    if input.unresolved_risks.is_empty() {
        lines.push("- none reported".into());
    } else {
        lines.extend(
            input
                .unresolved_risks
                .iter()
                .map(|value| format!("- {value}")),
        );
    }
    Ok(ReviewerEvidenceBundle {
        pull_request_url: input.pull_request_url.clone(),
        source_revision: input.source_revision.clone(),
        source_fingerprint: input.source_fingerprint.clone(),
        checks,
        artifacts,
        failures: input.failures.clone(),
        unresolved_risks: input.unresolved_risks.clone(),
        markdown: lines.join("\n"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input() -> ReviewerEvidenceInput {
        ReviewerEvidenceInput {
            pull_request_url: "https://github.com/acme/app/pull/42".into(),
            source_revision: "a".repeat(40),
            source_fingerprint: "source-1".into(),
            checks: vec![CheckEvidence {
                name: "test".into(),
                status: CheckResultStatus::Passed,
                source_fingerprint: "source-1".into(),
            }],
            expected_checks: vec!["test".into(), "lint".into()],
            expected_artifacts: vec!["app.apk".into()],
            artifacts: vec![ArtifactEvidence {
                name: "app.apk".into(),
                digest: "b".repeat(64),
                source_fingerprint: "old-source".into(),
            }],
            failures: vec!["lint failed".into()],
            unresolved_risks: vec!["Signer not independently verified".into()],
        }
    }
    #[test]
    fn binds_evidence_to_source_and_reports_missing_and_stale() {
        let bundle = create_reviewer_evidence_bundle(&input()).unwrap();
        assert_eq!(bundle.checks[0].status, CheckEvidenceStatus::Passed);
        assert_eq!(bundle.checks[1].status, CheckEvidenceStatus::Missing);
        assert_eq!(bundle.artifacts[0].status, ArtifactEvidenceStatus::Stale);
        assert!(bundle.markdown.contains("missing: lint"));
        assert!(!bundle.markdown.contains(&"b".repeat(64)));
        assert!(
            bundle
                .markdown
                .contains("Signer not independently verified")
        );
    }
    #[test]
    fn rejects_unverifiable_revision_url_and_oversized_lists() {
        let mut value = input();
        value.source_revision = "main".into();
        assert!(create_reviewer_evidence_bundle(&value).is_err());
        let mut value = input();
        value.pull_request_url = "http://example.com/pr".into();
        assert!(create_reviewer_evidence_bundle(&value).is_err());
        let mut value = input();
        value.failures = vec!["x".into(); 101];
        assert!(create_reviewer_evidence_bundle(&value).is_err());
    }
}
