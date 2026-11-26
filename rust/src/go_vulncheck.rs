use crate::command_output::{CapturedCommandOptions, CapturedCommandRunner};
use crate::go_commands::{GoOperation, create_go_command, resolve_go_workspace};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_AGE_DAYS: i64 = 7;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GoVulncheckError {
    InvalidInput(String),
    Workspace(String),
    Execution(String),
    TimedOut,
    ToolUnavailable,
    CommandFailed,
    InvalidOutput,
}
impl std::fmt::Display for GoVulncheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput(s) | Self::Workspace(s) | Self::Execution(s) => f.write_str(s),
            Self::TimedOut => f.write_str("govulncheck timed out"),
            Self::ToolUnavailable => f.write_str("govulncheck is not installed"),
            Self::CommandFailed => {
                f.write_str("govulncheck failed; raw output may contain private source paths")
            }
            Self::InvalidOutput => {
                f.write_str("govulncheck returned invalid or unsupported JSON output")
            }
        }
    }
}
impl std::error::Error for GoVulncheckError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoVulnerabilityFinding {
    pub advisory_id: String,
    pub reachability: &'static str,
    pub call_path_count: usize,
    pub fixed_version: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoVulncheckResult {
    pub tool: &'static str,
    pub workspace_path: String,
    pub package_patterns: Vec<String>,
    pub passed: bool,
    pub findings: Vec<GoVulnerabilityFinding>,
    pub vulnerability_count: usize,
    pub dependency_only_count: usize,
    pub call_path_count: usize,
    pub database_last_modified: Option<String>,
    pub database_age_days: Option<i64>,
    pub database_freshness: &'static str,
    pub summary: String,
}
#[derive(Clone, Debug)]
pub struct GoVulncheckOptions {
    pub repository_path: std::path::PathBuf,
    pub workspace_path: Option<std::path::PathBuf>,
    pub package_patterns: Option<Vec<String>>,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct GoVulncheckRuntime {
    pub now: Option<fn() -> chrono::DateTime<chrono::Utc>>,
}

#[derive(Default)]
struct Record {
    reachable: bool,
    call_path_count: usize,
    fixed_version: Option<String>,
}
struct ParsedStream {
    modified: Option<chrono::DateTime<chrono::Utc>>,
    findings: Vec<GoVulnerabilityFinding>,
}
fn timeout_option(value: Option<u64>) -> Result<u64, GoVulncheckError> {
    let v = value.unwrap_or(DEFAULT_TIMEOUT_MS);
    if v == 0 || v > MAX_TIMEOUT_MS {
        Err(GoVulncheckError::InvalidInput(
            "timeoutMs must be an integer between 1 and 300000".into(),
        ))
    } else {
        Ok(v)
    }
}
fn parse_stream(output: &str) -> Result<ParsedStream, GoVulncheckError> {
    if output.len() > MAX_OUTPUT_BYTES {
        return Err(GoVulncheckError::InvalidOutput);
    }
    let lines: Vec<_> = output.lines().filter(|s| !s.trim().is_empty()).collect();
    if lines.is_empty() || lines.len() > 100_000 {
        return Err(GoVulncheckError::InvalidOutput);
    }
    let mut configured = false;
    let mut modified = None;
    let mut records: BTreeMap<String, Record> = BTreeMap::new();
    for line in lines {
        let value: Value =
            serde_json::from_str(line).map_err(|_| GoVulncheckError::InvalidOutput)?;
        let obj = value.as_object().ok_or(GoVulncheckError::InvalidOutput)?;
        let keys = ["config", "progress", "osv", "finding"]
            .iter()
            .filter(|k| obj.contains_key(**k))
            .count();
        if keys != 1 {
            return Err(GoVulncheckError::InvalidOutput);
        }
        if let Some(config) = obj.get("config") {
            if configured
                || config.get("protocol_version").and_then(Value::as_str) != Some("v1.0.0")
            {
                return Err(GoVulncheckError::InvalidOutput);
            }
            configured = true;
            if let Some(date) = config.get("db_last_modified") {
                let text = date.as_str().ok_or(GoVulncheckError::InvalidOutput)?;
                modified = Some(
                    chrono::DateTime::parse_from_rfc3339(text)
                        .map_err(|_| GoVulncheckError::InvalidOutput)?
                        .with_timezone(&chrono::Utc),
                );
            }
        } else if let Some(progress) = obj.get("progress") {
            if !progress.is_object() {
                return Err(GoVulncheckError::InvalidOutput);
            }
        } else if let Some(osv) = obj.get("osv") {
            if osv.get("id").and_then(Value::as_str).is_none() {
                return Err(GoVulncheckError::InvalidOutput);
            }
        } else {
            let finding = obj.get("finding").unwrap();
            let id = finding
                .get("osv")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or(GoVulncheckError::InvalidOutput)?;
            let trace = finding.get("trace");
            if let Some(trace) = trace {
                if !trace.is_array() || trace.as_array().unwrap().iter().any(|f| !f.is_object()) {
                    return Err(GoVulncheckError::InvalidOutput);
                }
            }
            let frames = trace.and_then(Value::as_array);
            let reachable = frames.is_some_and(|frames| {
                frames.len() > 1
                    && frames
                        .iter()
                        .any(|f| f.get("function").and_then(Value::as_str).is_some())
            });
            let record = records.entry(id.into()).or_default();
            record.reachable |= reachable;
            if reachable {
                record.call_path_count += 1;
            }
            if let Some(fixed) = finding
                .get("fixed_version")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                record.fixed_version = Some(fixed.into());
            }
        }
    }
    if !configured {
        return Err(GoVulncheckError::InvalidOutput);
    }
    let findings = records
        .into_iter()
        .map(|(advisory_id, r)| GoVulnerabilityFinding {
            advisory_id,
            reachability: if r.reachable {
                "call-path"
            } else {
                "dependency-only"
            },
            call_path_count: r.call_path_count,
            fixed_version: r.fixed_version,
        })
        .collect();
    Ok(ParsedStream { modified, findings })
}

pub fn run_go_vulncheck(
    options: &GoVulncheckOptions,
    runner: &dyn CapturedCommandRunner,
    runtime: GoVulncheckRuntime,
) -> Result<GoVulncheckResult, GoVulncheckError> {
    let workspace =
        resolve_go_workspace(&options.repository_path, options.workspace_path.as_deref())
            .map_err(GoVulncheckError::Workspace)?;
    let patterns = options
        .package_patterns
        .clone()
        .unwrap_or_else(|| vec!["./...".into()]);
    create_go_command(GoOperation::List, &patterns, &[]).map_err(|_| {
        GoVulncheckError::InvalidInput(
            "packagePatterns must be valid, unique Go package patterns".into(),
        )
    })?;
    let timeout = timeout_option(options.timeout_ms)?;
    let mut args = vec!["-json".into()];
    args.extend(patterns.clone());
    let output = runner
        .run(&CapturedCommandOptions {
            file: "govulncheck".into(),
            args,
            cwd: workspace.workspace_root.clone(),
            timeout_ms: timeout,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| GoVulncheckError::Execution("govulncheck could not be executed".into()))?;
    if output.timed_out {
        return Err(GoVulncheckError::TimedOut);
    }
    if output.launch_error_code.is_some() {
        return Err(GoVulncheckError::ToolUnavailable);
    }
    if output.stdout_truncated || output.exit_code != 0 {
        return Err(GoVulncheckError::CommandFailed);
    }
    let parsed = parse_stream(&output.stdout)?;
    let now = runtime.now.map(|f| f()).unwrap_or_else(chrono::Utc::now);
    let age = parsed
        .modified
        .as_ref()
        .map(|d| (now - *d).num_milliseconds().div_euclid(86_400_000));
    let freshness = match age {
        None => "unknown",
        Some(n) if n < 0 => "unknown",
        Some(n) if n <= MAX_AGE_DAYS => "recent",
        _ => "stale",
    };
    let dependency = parsed
        .findings
        .iter()
        .filter(|f| f.reachability == "dependency-only")
        .count();
    let call_paths = parsed.findings.iter().map(|f| f.call_path_count).sum();
    let count = parsed.findings.len();
    let modified = parsed
        .modified
        .as_ref()
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    let displayed_age = age.filter(|n| *n >= 0);
    let summary = if count == 0 {
        "govulncheck found no known Go vulnerabilities".into()
    } else {
        format!(
            "govulncheck found {count} vulnerability group(s): {dependency} dependency-only, {call_paths} call-path finding(s)"
        )
    };
    Ok(GoVulncheckResult {
        tool: "govulncheck",
        workspace_path: options
            .workspace_path
            .as_deref()
            .unwrap_or(Path::new("."))
            .to_string_lossy()
            .into_owned(),
        package_patterns: patterns,
        passed: count == 0,
        findings: parsed.findings,
        vulnerability_count: count,
        dependency_only_count: dependency,
        call_path_count: call_paths,
        database_last_modified: modified,
        database_age_days: displayed_age,
        database_freshness: freshness,
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_sanitized_findings_and_deduplicates_advisories() {
        let s = r#"{"config":{"protocol_version":"v1.0.0","db_last_modified":"2026-02-01T00:00:00Z"}}
{"finding":{"osv":"GO-2","trace":[{"module":"secret"}]}}
{"finding":{"osv":"GO-1","trace":[{"function":"main"},{"function":"call"}],"fixed_version":"v1.2"}}
{"finding":{"osv":"GO-1","trace":[{"function":"main"},{"function":"call"}]}}"#;
        let p = parse_stream(s).unwrap();
        assert_eq!(p.findings.len(), 2);
        assert_eq!(p.findings[0].call_path_count, 2);
        assert_eq!(p.findings[0].fixed_version.as_deref(), Some("v1.2"));
        assert!(!format!("{:?}", p.findings).contains("secret"));
    }
    #[test]
    fn rejects_unknown_protocol_and_bad_stream() {
        assert!(parse_stream("not-json").is_err());
        assert!(parse_stream(r#"{"config":{"protocol_version":"v2"}}"#).is_err());
        assert!(timeout_option(Some(300001)).is_err());
    }
}
#[cfg(test)]
mod operation_tests {
    use super::*;
    use crate::command_output::CapturedCommand;

    fn fixed_now() -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339("2026-03-03T00:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc)
    }

    #[test]
    fn command_execution_keeps_scope_and_database_freshness() {
        let dir = tempfile::tempdir().unwrap();
        let options = GoVulncheckOptions {
            repository_path: dir.path().into(),
            workspace_path: None,
            package_patterns: Some(vec!["./pkg/...".into()]),
            timeout_ms: Some(2_345),
        };
        let runner = |call: &CapturedCommandOptions| {
            assert_eq!(call.file.as_path(), Path::new("govulncheck"));
            assert_eq!(call.args, ["-json", "./pkg/..."]);
            assert_eq!(call.timeout_ms, 2_345);
            let stdout = r#"{"config":{"protocol_version":"v1.0.0","db_last_modified":"2026-03-02T00:00:00Z"}}"#.into();
            Ok(CapturedCommand {
                exit_code: 0,
                stdout,
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        };
        let result = run_go_vulncheck(
            &options,
            &runner,
            GoVulncheckRuntime {
                now: Some(fixed_now),
            },
        )
        .unwrap();
        assert!(result.passed);
        assert_eq!(result.database_age_days, Some(1));
        assert_eq!(result.database_freshness, "recent");
        assert_eq!(result.workspace_path, std::path::PathBuf::from("."));
    }
    #[test]
    fn future_database_timestamp_is_unknown() {
        let dir = tempfile::tempdir().unwrap();
        let options = GoVulncheckOptions {
            repository_path: dir.path().into(),
            workspace_path: None,
            package_patterns: None,
            timeout_ms: None,
        };
        let runner = |_: &CapturedCommandOptions| {
            Ok(CapturedCommand {
                exit_code: 0,
                stdout: r#"{"config":{"protocol_version":"v1.0.0","db_last_modified":"2026-03-03T01:00:00Z"}}"#.into(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        };
        let result = run_go_vulncheck(
            &options,
            &runner,
            GoVulncheckRuntime {
                now: Some(fixed_now),
            },
        )
        .unwrap();
        assert_eq!(result.database_freshness, "unknown");
    }
}
