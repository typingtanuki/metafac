//! LCOV parsing bound to explicit source fingerprints and report digests.

use crate::source_snapshot::working_tree_fingerprint;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path};

const MAX_REPORT_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct CoverageEvidenceOptions {
    pub repository_path: String,
    pub report_path: String,
    pub source_fingerprint: String,
    pub changed_lines: Option<BTreeMap<String, Vec<u64>>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CoverageMetric {
    pub covered: u64,
    pub total: u64,
    pub percentage: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageEvidence {
    pub format: String,
    pub metric: String,
    pub source_fingerprint: String,
    pub report_sha256: String,
    pub scope: Vec<String>,
    pub line_coverage: CoverageMetric,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_line_coverage: Option<CoverageMetric>,
}

fn metric(covered: u64, total: u64) -> CoverageMetric {
    CoverageMetric {
        covered,
        total,
        percentage: if total == 0 {
            0.0
        } else {
            covered as f64 / total as f64 * 100.0
        },
    }
}

fn normalized_source(source: &str) -> Result<String, String> {
    let path = Path::new(source);
    if source.is_empty()
        || path.is_absolute()
        || source.contains('\0')
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("LCOV source escapes repository or is invalid".into());
    }
    Ok(path
        .components()
        .filter_map(|part| match part {
            Component::Normal(value) => Some(value.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/"))
}

/// Parses bounded LCOV data and binds its digest and metrics to an unchanged working tree.
pub fn parse_coverage_evidence(
    options: &CoverageEvidenceOptions,
) -> Result<CoverageEvidence, String> {
    if options.repository_path.trim().is_empty()
        || options.report_path.trim().is_empty()
        || options.source_fingerprint.trim().is_empty()
    {
        return Err("Coverage evidence paths and source fingerprint are required".into());
    }
    let root = fs::canonicalize(&options.repository_path).map_err(|error| error.to_string())?;
    let before = working_tree_fingerprint(&root)?;
    if before != options.source_fingerprint {
        return Err("Coverage report source fingerprint is stale".into());
    }
    let selected = Path::new(&options.report_path);
    if selected.is_absolute()
        || selected
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("Coverage report must resolve inside the repository".into());
    }
    let report = fs::canonicalize(root.join(selected)).map_err(|error| error.to_string())?;
    if !report.starts_with(&root) {
        return Err("Coverage report must resolve inside the repository".into());
    }
    let info = fs::symlink_metadata(&report).map_err(|error| error.to_string())?;
    if !info.file_type().is_file() || info.len() > MAX_REPORT_BYTES {
        return Err("Coverage report must be a regular file no larger than 64 MiB".into());
    }
    let bytes = fs::read(&report).map_err(|error| error.to_string())?;
    let report_sha256 = format!("{:x}", Sha256::digest(&bytes));
    let text =
        std::str::from_utf8(&bytes).map_err(|_| "LCOV report is not valid UTF-8".to_owned())?;
    let mut sources: BTreeMap<String, BTreeMap<u64, u64>> = BTreeMap::new();
    let mut current: Option<String> = None;
    for (index, line) in text.lines().enumerate() {
        if let Some(source) = line.strip_prefix("SF:") {
            let name = normalized_source(source)
                .map_err(|_| format!("Invalid LCOV source path on line {}", index + 1))?;
            if sources.contains_key(&name) {
                return Err(format!("Duplicate LCOV source record: {name}"));
            }
            sources.insert(name.clone(), BTreeMap::new());
            current = Some(name);
        } else if let Some(data) = line.strip_prefix("DA:") {
            let name = current.as_ref().ok_or_else(|| {
                format!(
                    "LCOV line data appears before source record on line {}",
                    index + 1
                )
            })?;
            let mut fields = data.split(',');
            let number = fields.next().and_then(|value| value.parse::<u64>().ok());
            let hits = fields.next().and_then(|value| value.parse::<u64>().ok());
            let valid_tail = fields
                .next()
                .map(|value| !value.is_empty() || data.matches(',').count() >= 2)
                .unwrap_or(true);
            let (Some(number), Some(hits)) = (number, hits) else {
                return Err(format!("Invalid LCOV line data on line {}", index + 1));
            };
            let lines = sources.get_mut(name).expect("current source is registered");
            if number == 0
                || number > 9_007_199_254_740_991
                || hits > 9_007_199_254_740_991
                || !valid_tail
                || lines.insert(number, hits).is_some()
            {
                return Err(format!(
                    "Invalid or duplicate LCOV line entry on line {}",
                    index + 1
                ));
            }
        } else if line == "end_of_record" {
            current = None;
        }
    }
    if sources.is_empty() {
        return Err("LCOV report contains no source records".into());
    }
    let mut covered = 0;
    let mut total = 0;
    for lines in sources.values() {
        for hits in lines.values() {
            total += 1;
            if *hits > 0 {
                covered += 1;
            }
        }
    }
    let changed_line_coverage = if let Some(changed) = &options.changed_lines {
        let mut changed_covered = 0;
        let mut changed_total = 0;
        for (file, line_numbers) in changed {
            let name = file.replace('\\', "/");
            let lines = sources.get(&name).ok_or_else(|| {
                format!("Changed source file is not present in LCOV report: {name}")
            })?;
            for number in line_numbers.iter().copied().collect::<BTreeSet<_>>() {
                let hits = lines.get(&number).ok_or_else(|| {
                    format!("Changed line {name}:{number} is not present in LCOV report")
                })?;
                changed_total += 1;
                if *hits > 0 {
                    changed_covered += 1;
                }
            }
        }
        Some(metric(changed_covered, changed_total))
    } else {
        None
    };
    if working_tree_fingerprint(&root)? != before {
        return Err("Source or coverage report changed while coverage evidence was parsed".into());
    }
    Ok(CoverageEvidence {
        format: "lcov".into(),
        metric: "line-total".into(),
        source_fingerprint: before,
        report_sha256,
        scope: sources.into_keys().collect(),
        line_coverage: metric(covered, total),
        changed_line_coverage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::tempdir;

    fn repository() -> (tempfile::TempDir, String) {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".gitignore"), "coverage.info\n").unwrap();
        fs::write(dir.path().join("source.rs"), "source\n").unwrap();
        assert!(
            Command::new("git")
                .args(["init", "-q"])
                .current_dir(dir.path())
                .status()
                .unwrap()
                .success()
        );
        assert!(
            Command::new("git")
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.test",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "base"
                ])
                .current_dir(dir.path())
                .status()
                .unwrap()
                .success()
        );
        let fingerprint = working_tree_fingerprint(dir.path()).unwrap();
        (dir, fingerprint)
    }

    #[test]
    fn binds_digest_and_optional_changed_line_metric() {
        let (dir, fingerprint) = repository();
        fs::write(
            dir.path().join("coverage.info"),
            "SF:source.rs\nDA:1,1\nDA:2,0\nend_of_record\n",
        )
        .unwrap();
        let result = parse_coverage_evidence(&CoverageEvidenceOptions {
            repository_path: dir.path().to_string_lossy().into(),
            report_path: "coverage.info".into(),
            source_fingerprint: fingerprint,
            changed_lines: Some(BTreeMap::from([("source.rs".into(), vec![1, 2])])),
        })
        .unwrap();
        assert_eq!(result.line_coverage, metric(1, 2));
        assert_eq!(result.changed_line_coverage, Some(metric(1, 2)));
        assert_eq!(result.report_sha256.len(), 64);
    }

    #[test]
    fn rejects_stale_fingerprint_malformed_data_and_oversize() {
        let (dir, fingerprint) = repository();
        fs::write(dir.path().join("coverage.info"), "DA:1,1\n").unwrap();
        let options = CoverageEvidenceOptions {
            repository_path: dir.path().to_string_lossy().into(),
            report_path: "coverage.info".into(),
            source_fingerprint: fingerprint.clone(),
            changed_lines: None,
        };
        assert!(
            parse_coverage_evidence(&CoverageEvidenceOptions {
                source_fingerprint: "stale".into(),
                ..options.clone()
            })
            .unwrap_err()
            .contains("stale")
        );
        assert!(
            parse_coverage_evidence(&options)
                .unwrap_err()
                .contains("before source record")
        );
        fs::write(
            dir.path().join("coverage.info"),
            vec![0; MAX_REPORT_BYTES as usize + 1],
        )
        .unwrap();
        let current = working_tree_fingerprint(dir.path()).unwrap();
        assert!(
            parse_coverage_evidence(&CoverageEvidenceOptions {
                source_fingerprint: current,
                ..options
            })
            .unwrap_err()
            .contains("64 MiB")
        );
    }
}
