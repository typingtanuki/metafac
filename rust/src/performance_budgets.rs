//! Explicit performance baselines and repository-bound artifact/Android measurements.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAX_CONTEXT_ITEMS: usize = 64;
const MAX_CONTEXT_TEXT_LENGTH: usize = 256;
const MAX_REPORT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SAMPLES: usize = 10_000;

#[derive(Clone, Debug, PartialEq)]
pub struct PerformanceBudgetBaseline {
    pub id: String,
    pub metric_name: String,
    pub unit: String,
    pub value: f64,
    pub direction: String,
    pub maximum_regression_percent: f64,
    pub environment: BTreeMap<String, String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct PerformanceBudgetMeasurement {
    pub metric_name: String,
    pub unit: String,
    pub value: f64,
    pub tool_versions: BTreeMap<String, String>,
    pub environment: BTreeMap<String, String>,
}
#[derive(Clone, Debug, PartialEq)]
pub enum PerformanceBudgetSource {
    CallerMeasurement,
    ArtifactSize {
        artifact_path: String,
        artifact_sha256: String,
        size_bytes: u64,
    },
    AndroidMacrobenchmark {
        report_path: String,
        report_sha256: String,
        benchmark_name: String,
        benchmark_class: Option<String>,
        sample_count: usize,
    },
}
#[derive(Clone, Debug, PartialEq)]
pub struct PerformanceBudgetResult {
    pub passed: bool,
    pub baseline_id: String,
    pub metric_name: String,
    pub unit: String,
    pub measured_value: f64,
    pub baseline_value: f64,
    pub maximum_regression_percent: f64,
    pub regression_percent: Option<f64>,
    pub environment: BTreeMap<String, String>,
    pub environment_differences: Vec<String>,
    pub source: PerformanceBudgetSource,
}
#[derive(Clone, Debug)]
pub struct ArtifactSizeBudgetOptions {
    pub repository_path: PathBuf,
    pub artifact_path: PathBuf,
    pub baseline: PerformanceBudgetBaseline,
    pub tool_versions: BTreeMap<String, String>,
}
#[derive(Clone, Debug)]
pub struct AndroidMacrobenchmarkBudgetOptions {
    pub repository_path: PathBuf,
    pub report_path: PathBuf,
    pub benchmark_name: String,
    pub benchmark_class: Option<String>,
    pub baseline: PerformanceBudgetBaseline,
    pub tool_versions: BTreeMap<String, String>,
}

fn text(value: &str, label: &str) -> Result<String, String> {
    if value.trim().is_empty() || value.len() > MAX_CONTEXT_TEXT_LENGTH {
        Err(format!(
            "{label} must be a non-empty string no longer than {MAX_CONTEXT_TEXT_LENGTH} characters"
        ))
    } else {
        Ok(value.into())
    }
}
fn number(value: f64, label: &str) -> Result<f64, String> {
    if !value.is_finite() || value < 0.0 {
        Err(format!("{label} must be a finite non-negative number"))
    } else {
        Ok(value)
    }
}
fn string_map(
    values: &BTreeMap<String, String>,
    label: &str,
) -> Result<BTreeMap<String, String>, String> {
    if values.len() > MAX_CONTEXT_ITEMS {
        return Err(format!("{label} has too many entries"));
    }
    let mut clean = BTreeMap::new();
    for (key, value) in values {
        clean.insert(
            text(key, &format!("{label} key"))?,
            text(value, &format!("{label} value"))?,
        );
    }
    Ok(clean)
}
fn validate_baseline(b: &PerformanceBudgetBaseline) -> Result<PerformanceBudgetBaseline, String> {
    let id = text(&b.id, "Baseline id")?;
    let metric_name = text(&b.metric_name, "Baseline metricName")?;
    let unit = text(&b.unit, "Baseline unit")?;
    let value = number(b.value, "Baseline value")?;
    if b.direction != "lower-is-better" && b.direction != "higher-is-better" {
        return Err("Baseline direction is invalid".into());
    }
    if !b.maximum_regression_percent.is_finite()
        || !(0.0..=1000.0).contains(&b.maximum_regression_percent)
    {
        return Err("Baseline maximumRegressionPercent must be between 0 and 1000".into());
    }
    let environment = string_map(&b.environment, "Baseline environment")?;
    if environment.is_empty() {
        return Err("Baseline environment must not be empty".into());
    }
    Ok(PerformanceBudgetBaseline {
        id,
        metric_name,
        unit,
        value,
        direction: b.direction.clone(),
        maximum_regression_percent: b.maximum_regression_percent,
        environment,
    })
}
fn compare(
    measurement: &PerformanceBudgetMeasurement,
    baseline: &PerformanceBudgetBaseline,
    extra: &BTreeMap<String, String>,
    source: PerformanceBudgetSource,
) -> Result<PerformanceBudgetResult, String> {
    let b = validate_baseline(baseline)?;
    let metric_name = text(&measurement.metric_name, "Measurement metricName")?;
    let unit = text(&measurement.unit, "Measurement unit")?;
    let value = number(measurement.value, "Measurement value")?;
    if metric_name != b.metric_name {
        return Err(format!(
            "Measurement metric {metric_name} does not match baseline metric {}",
            b.metric_name
        ));
    }
    if unit != b.unit {
        return Err(format!(
            "Measurement unit {unit} does not match baseline unit {}",
            b.unit
        ));
    }
    let tools = string_map(&measurement.tool_versions, "Tool versions")?;
    let measured_env = string_map(&measurement.environment, "Measurement environment")?;
    let additional = string_map(extra, "Additional environment")?;
    let mut environment = BTreeMap::new();
    environment.insert("host.platform".into(), std::env::consts::OS.into());
    environment.insert("host.architecture".into(), std::env::consts::ARCH.into());
    for (k, v) in tools {
        environment.insert(format!("tool.{k}"), v);
    }
    for (k, v) in measured_env {
        environment.insert(format!("measurement.{k}"), v);
    }
    environment.extend(additional);
    let max_delta = b.value * b.maximum_regression_percent / 100.0;
    let passed = if b.direction == "lower-is-better" {
        value <= b.value + max_delta
    } else {
        value >= b.value - max_delta
    };
    let regression = if b.value == 0.0 {
        if value == 0.0 { Some(0.0) } else { None }
    } else {
        let r = if b.direction == "lower-is-better" {
            (value - b.value) / b.value * 100.0
        } else {
            (b.value - value) / b.value * 100.0
        };
        if r.is_finite() { Some(r) } else { None }
    };
    let keys: std::collections::BTreeSet<_> = b
        .environment
        .keys()
        .chain(environment.keys())
        .cloned()
        .collect();
    let diffs = keys
        .into_iter()
        .filter(|k| b.environment.get(k) != environment.get(k))
        .map(|k| {
            format!(
                "{k}: {} -> {}",
                b.environment
                    .get(&k)
                    .map(String::as_str)
                    .unwrap_or("<missing>"),
                environment
                    .get(&k)
                    .map(String::as_str)
                    .unwrap_or("<missing>")
            )
        })
        .collect();
    Ok(PerformanceBudgetResult {
        passed,
        baseline_id: b.id,
        metric_name,
        unit,
        measured_value: value,
        baseline_value: b.value,
        maximum_regression_percent: b.maximum_regression_percent,
        regression_percent: regression,
        environment,
        environment_differences: diffs,
        source,
    })
}
/// Compares a caller-supplied measurement with a validated explicit baseline.
pub fn compare_performance_budget(
    measurement: &PerformanceBudgetMeasurement,
    baseline: &PerformanceBudgetBaseline,
) -> Result<PerformanceBudgetResult, String> {
    compare(
        measurement,
        baseline,
        &BTreeMap::new(),
        PerformanceBudgetSource::CallerMeasurement,
    )
}

fn confined_file(root: &Path, selected: &Path, label: &str) -> Result<(PathBuf, String), String> {
    if selected.as_os_str().is_empty()
        || selected.to_string_lossy().trim().is_empty()
        || selected.to_string_lossy().contains('\0')
        || selected.is_absolute()
    {
        return Err(format!("{label} must be a repository-relative path"));
    }
    let root = fs::canonicalize(root).map_err(|_| "Could not resolve repository path")?;
    let mut candidate = root.clone();
    for c in selected.components() {
        match c {
            Component::Normal(s) => candidate.push(s),
            Component::CurDir => {}
            Component::ParentDir => {
                if !candidate.pop() || !candidate.starts_with(&root) {
                    return Err(format!("{label} must remain inside the repository"));
                }
            }
            _ => return Err(format!("{label} must remain inside the repository")),
        }
    }
    if !candidate.starts_with(&root) {
        return Err(format!("{label} must remain inside the repository"));
    }
    let meta =
        fs::symlink_metadata(&candidate).map_err(|_| format!("{label} could not be read"))?;
    if !meta.file_type().is_file() {
        return Err(format!("{label} must be a regular non-symlink file"));
    }
    let resolved =
        fs::canonicalize(&candidate).map_err(|_| format!("{label} could not be read"))?;
    if !resolved.starts_with(&root) {
        return Err(format!("{label} must remain inside the repository"));
    }
    let rel = resolved
        .strip_prefix(&root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    Ok((resolved, rel))
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn digest_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|_| "Artifact could not be read")?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Artifact could not be read")?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn stable(before: &fs::Metadata, after: &fs::Metadata) -> bool {
    before.file_type().is_file()
        && after.file_type().is_file()
        && !after.file_type().is_symlink()
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
        && file_identity_matches(before, after)
}
#[cfg(unix)]
fn file_identity_matches(before: &fs::Metadata, after: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    before.dev() == after.dev() && before.ino() == after.ino()
}
#[cfg(not(unix))]
fn file_identity_matches(_before: &fs::Metadata, _after: &fs::Metadata) -> bool {
    true
}
/// Measures exact bytes and binds the result to the artifact's SHA-256 digest.
pub fn check_artifact_size_budget(
    options: &ArtifactSizeBudgetOptions,
) -> Result<PerformanceBudgetResult, String> {
    let baseline = validate_baseline(&options.baseline)?;
    if baseline.unit != "bytes" {
        return Err("Artifact size baseline unit must be bytes".into());
    }
    let (path, rel) = confined_file(
        &options.repository_path,
        &options.artifact_path,
        "Artifact path",
    )?;
    let before = fs::symlink_metadata(&path).map_err(|_| "Artifact could not be read")?;
    if before.len() > 9_007_199_254_740_991 {
        return Err("Artifact size is outside the supported byte range".into());
    }
    let artifact_sha256 = digest_file(&path)?;
    let after = fs::symlink_metadata(&path).map_err(|_| "Artifact could not be read")?;
    if !stable(&before, &after) {
        return Err("Artifact changed while measuring its size".into());
    }
    let measured = before.len();
    compare(
        &PerformanceBudgetMeasurement {
            metric_name: baseline.metric_name.clone(),
            unit: "bytes".into(),
            value: measured as f64,
            tool_versions: options.tool_versions.clone(),
            environment: BTreeMap::new(),
        },
        &baseline,
        &BTreeMap::new(),
        PerformanceBudgetSource::ArtifactSize {
            artifact_path: rel,
            artifact_sha256,
            size_bytes: measured,
        },
    )
}
fn object(value: &Value) -> Option<&serde_json::Map<String, Value>> {
    value.as_object()
}
fn android_environment(report: &Value) -> BTreeMap<String, String> {
    let context = report.get("context");
    let build = context.and_then(|v| v.get("build"));
    let version = build.and_then(|v| v.get("version"));
    let fields = [
        ("android.brand", build.and_then(|v| v.get("brand"))),
        ("android.device", build.and_then(|v| v.get("device"))),
        ("android.model", build.and_then(|v| v.get("model"))),
        ("android.sdk", version.and_then(|v| v.get("sdk"))),
        (
            "android.cpuCoreCount",
            context.and_then(|v| v.get("cpuCoreCount")),
        ),
        (
            "android.cpuMaxFreqHz",
            context.and_then(|v| v.get("cpuMaxFreqHz")),
        ),
        (
            "android.memTotalBytes",
            context.and_then(|v| v.get("memTotalBytes")),
        ),
        (
            "android.cpuLocked",
            context.and_then(|v| v.get("cpuLocked")),
        ),
        (
            "android.sustainedPerformanceModeEnabled",
            context.and_then(|v| v.get("sustainedPerformanceModeEnabled")),
        ),
    ];
    fields
        .into_iter()
        .filter_map(|(k, v)| {
            let s = match v? {
                Value::String(s) => Some(s.clone()),
                Value::Bool(b) => Some(b.to_string()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            }?;
            Some((k.into(), s))
        })
        .collect()
}
/// Reads one selected Macrobenchmark metric median and binds the result to report bytes.
pub fn check_android_macrobenchmark_budget(
    options: &AndroidMacrobenchmarkBudgetOptions,
) -> Result<PerformanceBudgetResult, String> {
    let baseline = validate_baseline(&options.baseline)?;
    text(&options.benchmark_name, "Benchmark name")?;
    if let Some(class) = &options.benchmark_class {
        text(class, "Benchmark class")?;
    }
    let (path, rel) = confined_file(
        &options.repository_path,
        &options.report_path,
        "Macrobenchmark report path",
    )?;
    let before =
        fs::symlink_metadata(&path).map_err(|_| "Macrobenchmark report could not be read")?;
    if before.len() > MAX_REPORT_BYTES {
        return Err("Macrobenchmark report exceeds the supported size limit".into());
    }
    let bytes = fs::read(&path).map_err(|_| "Macrobenchmark report could not be read")?;
    let after =
        fs::symlink_metadata(&path).map_err(|_| "Macrobenchmark report could not be read")?;
    if !stable(&before, &after) {
        return Err("Macrobenchmark report changed while reading it".into());
    }
    let report: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Macrobenchmark report is not valid JSON")?;
    if object(&report).is_none() {
        return Err("Macrobenchmark report must be an object".into());
    }
    let benchmarks = report
        .get("benchmarks")
        .and_then(Value::as_array)
        .ok_or("Macrobenchmark report has no benchmark results")?;
    let matching: Vec<&Value> = benchmarks
        .iter()
        .filter(|b| {
            b.get("name").and_then(Value::as_str) == Some(&options.benchmark_name)
                && options
                    .benchmark_class
                    .as_ref()
                    .is_none_or(|c| b.get("className").and_then(Value::as_str) == Some(c))
        })
        .collect();
    if matching.len() != 1 {
        return Err("Macrobenchmark selection must match exactly one result".into());
    }
    let metric = matching[0]
        .get("metrics")
        .and_then(|m| m.get(&baseline.metric_name))
        .ok_or("Macrobenchmark metric is missing")?;
    let median = metric
        .get("median")
        .and_then(Value::as_f64)
        .ok_or("Macrobenchmark median must be a finite non-negative number")?;
    number(median, "Macrobenchmark median")?;
    let runs = metric
        .get("runs")
        .and_then(Value::as_array)
        .ok_or("Macrobenchmark metric runs are missing or invalid")?;
    if runs.is_empty()
        || runs.len() > MAX_SAMPLES
        || runs
            .iter()
            .any(|v| v.as_f64().is_none_or(|n| !n.is_finite() || n < 0.0))
    {
        return Err("Macrobenchmark metric runs are missing or invalid".into());
    }
    compare(
        &PerformanceBudgetMeasurement {
            metric_name: baseline.metric_name.clone(),
            unit: baseline.unit.clone(),
            value: median,
            tool_versions: options.tool_versions.clone(),
            environment: BTreeMap::new(),
        },
        &baseline,
        &android_environment(&report),
        PerformanceBudgetSource::AndroidMacrobenchmark {
            report_path: rel,
            report_sha256: digest(&bytes),
            benchmark_name: options.benchmark_name.clone(),
            benchmark_class: options.benchmark_class.clone().filter(|s| !s.is_empty()),
            sample_count: runs.len(),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn baseline() -> PerformanceBudgetBaseline {
        PerformanceBudgetBaseline {
            id: "base".into(),
            metric_name: "startup".into(),
            unit: "ms".into(),
            value: 100.0,
            direction: "lower-is-better".into(),
            maximum_regression_percent: 5.0,
            environment: BTreeMap::from([("host.platform".into(), std::env::consts::OS.into())]),
        }
    }
    #[test]
    fn compares_boundaries_and_rejects_malformed_baselines() {
        let b = baseline();
        let m = PerformanceBudgetMeasurement {
            metric_name: "startup".into(),
            unit: "ms".into(),
            value: 105.0,
            tool_versions: BTreeMap::new(),
            environment: BTreeMap::new(),
        };
        assert!(compare_performance_budget(&m, &b).unwrap().passed);
        let mut m = m.clone();
        m.value = 105.0001;
        assert!(!compare_performance_budget(&m, &b).unwrap().passed);
        let mut bad = b;
        bad.maximum_regression_percent = 1001.0;
        assert!(validate_baseline(&bad).is_err());
    }
    #[test]
    fn artifact_measurement_hashes_content_and_rejects_escape_or_symlink() {
        let root = tempdir().unwrap();
        fs::write(root.path().join("a.apk"), b"apk").unwrap();
        let mut b = baseline();
        b.unit = "bytes".into();
        b.value = 3.0;
        let o = ArtifactSizeBudgetOptions {
            repository_path: root.path().into(),
            artifact_path: "a.apk".into(),
            baseline: b.clone(),
            tool_versions: BTreeMap::new(),
        };
        let r = check_artifact_size_budget(&o).unwrap();
        assert_eq!(
            r.source,
            PerformanceBudgetSource::ArtifactSize {
                artifact_path: "a.apk".into(),
                artifact_sha256: digest(b"apk"),
                size_bytes: 3
            }
        );
        let mut escape = o.clone();
        escape.artifact_path = "../nope".into();
        assert!(check_artifact_size_budget(&escape).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path().join("a.apk"), root.path().join("link"))
                .unwrap();
            let mut link = o;
            link.artifact_path = "link".into();
            assert!(check_artifact_size_budget(&link).is_err());
        }
    }
    #[test]
    fn macrobenchmark_binds_report_and_rejects_invalid_or_ambiguous_evidence() {
        let root = tempdir().unwrap();
        let path = root.path().join("report.json");
        let body=br#"{"context":{"build":{"model":"Pixel"}},"benchmarks":[{"name":"start","metrics":{"startup":{"median":105,"runs":[100,105,110]}}}]}"#;
        fs::write(&path, body).unwrap();
        let mut b = baseline();
        b.environment.insert("android.model".into(), "Pixel".into());
        let opts = AndroidMacrobenchmarkBudgetOptions {
            repository_path: root.path().into(),
            report_path: "report.json".into(),
            benchmark_name: "start".into(),
            benchmark_class: None,
            baseline: b,
            tool_versions: BTreeMap::new(),
        };
        let r = check_android_macrobenchmark_budget(&opts).unwrap();
        assert_eq!(
            r.source,
            PerformanceBudgetSource::AndroidMacrobenchmark {
                report_path: "report.json".into(),
                report_sha256: digest(body),
                benchmark_name: "start".into(),
                benchmark_class: None,
                sample_count: 3
            }
        );
        fs::write(&path, b"not json").unwrap();
        assert!(
            check_android_macrobenchmark_budget(&opts)
                .unwrap_err()
                .contains("valid JSON")
        );
    }
    #[test]
    fn changed_macrobenchmark_report_has_distinct_bound_evidence() {
        let root = tempdir().unwrap();
        let report_path = root.path().join("report.json");
        let make_report = |median| {
            format!(
                r#"{{"benchmarks":[{{"name":"start","metrics":{{"startup":{{"median":{median},"runs":[100,105]}}}}}}]}}"#
            )
        };
        fs::write(&report_path, make_report(100)).unwrap();
        let options = AndroidMacrobenchmarkBudgetOptions {
            repository_path: root.path().into(),
            report_path: "report.json".into(),
            benchmark_name: "start".into(),
            benchmark_class: None,
            baseline: baseline(),
            tool_versions: BTreeMap::new(),
        };
        let first = check_android_macrobenchmark_budget(&options).unwrap();
        fs::write(&report_path, make_report(101)).unwrap();
        let second = check_android_macrobenchmark_budget(&options).unwrap();
        assert_ne!(first.source, second.source);
    }
}
