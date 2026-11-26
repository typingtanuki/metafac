//! Opt-in Lighthouse audits with bounded output and safe URL validation.

use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use crate::process_diagnostics::{process_diagnostics, sanitize_diagnostic_text};
use serde_json::Value;
use std::fs;
use std::path::Path;

use url::Url;

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LighthouseResult {
    pub tool: &'static str,
    pub passed: bool,
    pub summary: String,
}

#[derive(Clone, Debug)]
struct AuditOptions {
    url: Url,
    timeout_ms: u64,
}

fn read_config(repository_path: &Path) -> Result<Option<AuditOptions>, String> {
    let contents = match fs::read_to_string(repository_path.join(".software-factory.json")) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("Could not read .software-factory.json Lighthouse configuration".into());
        }
    };
    let value: Value = serde_json::from_str(&contents)
        .map_err(|_| "Could not read .software-factory.json Lighthouse configuration")?;
    let config = value
        .as_object()
        .ok_or(".software-factory.json must contain an object")?;
    let Some(audit) = config.get("lighthouse") else {
        return Ok(None);
    };
    let audit = audit
        .as_object()
        .ok_or("lighthouse configuration must be an object")?;
    let url_value = audit.get("url").and_then(Value::as_str).unwrap_or("");
    let url =
        Url::parse(url_value).map_err(|_| "lighthouse.url must be an absolute HTTP(S) URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("lighthouse.url must be an HTTP(S) URL without credentials".into());
    }
    let timeout_ms = audit
        .get("timeoutMs")
        .map(|value| {
            value
                .as_u64()
                .filter(|value| (1_000..=MAX_TIMEOUT_MS).contains(value))
                .ok_or(format!(
                    "Lighthouse timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
                ))
        })
        .transpose()?
        .unwrap_or(DEFAULT_TIMEOUT_MS);
    Ok(Some(AuditOptions { url, timeout_ms }))
}

fn summarize_report(stdout: &str) -> Result<String, String> {
    let report: Value = serde_json::from_str(stdout)
        .map_err(|_| "Lighthouse returned invalid JSON output".to_owned())?;
    let categories = report.get("categories").and_then(Value::as_object);
    let scores = ["accessibility", "performance", "seo", "best-practices"].map(|category| {
        let score = categories
            .and_then(|categories| categories.get(category))
            .and_then(|category| category.get("score"))
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        format!("{category} {}", (score * 100.0).round() as i64)
    });
    let audits = report
        .get("audits")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|audits| audits.values());
    let mut findings = Vec::with_capacity(5);
    let mut remaining = 0usize;
    for audit in audits {
        let Some(score) = audit.get("score").and_then(Value::as_f64) else {
            continue;
        };
        if score >= 1.0 {
            continue;
        }
        let mode = audit.get("scoreDisplayMode").and_then(Value::as_str);
        if mode.is_some_and(|mode| !["numeric", "binary", "metricSavings"].contains(&mode)) {
            continue;
        }
        if findings.len() < 5 {
            let title = audit
                .get("title")
                .and_then(Value::as_str)
                .or_else(|| audit.get("description").and_then(Value::as_str))
                .unwrap_or("Unscored Lighthouse audit");
            findings.push(sanitize_diagnostic_text(title, 300));
        } else {
            remaining += 1;
        }
    }
    let detail = if findings.is_empty() {
        String::new()
    } else {
        format!(
            "; findings: {}{}",
            findings.join("; "),
            if remaining > 0 {
                format!("; and {remaining} more")
            } else {
                String::new()
            }
        )
    };
    Ok(format!(
        "Lighthouse audit completed: {}{detail}",
        scores.join(", ")
    ))
}

/// Runs the audit only when Lighthouse is configured for this repository.
pub fn run_configured_lighthouse(
    repository_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<Option<LighthouseResult>, String> {
    let Some(options) = read_config(repository_path)? else {
        return Ok(None);
    };
    let result = runner
        .run(&CapturedCommandOptions {
            file: "npm".into(),
            args: vec![
                "exec".into(),
                "--offline".into(),
                "--".into(),
                "lighthouse".into(),
                options.url.to_string(),
                "--output=json".into(),
                "--chrome-flags=--headless --no-sandbox".into(),
            ],
            cwd: repository_path.to_owned(),
            timeout_ms: options.timeout_ms,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err("Lighthouse audit timed out".into());
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(
            "Lighthouse is not installed; install it in the project to enable this check".into(),
        );
    }
    if result.stdout_truncated || result.stderr_truncated {
        return Err("Lighthouse output exceeded the configured size limit".into());
    }
    if result.exit_code != 0 {
        return Ok(Some(LighthouseResult {
            tool: "lighthouse",
            passed: false,
            summary: format!(
                "Lighthouse failed (exit {}){}",
                result.exit_code,
                process_diagnostics(Some(&result.stderr), Some(&result.stdout), None)
            ),
        }));
    }
    Ok(Some(LighthouseResult {
        tool: "lighthouse",
        passed: true,
        summary: summarize_report(&result.stdout)?,
    }))
}

/// Runs a configured Lighthouse audit with the system process runner.
pub fn run_configured_lighthouse_system(
    repository_path: &Path,
) -> Result<Option<LighthouseResult>, String> {
    run_configured_lighthouse(repository_path, &SystemCapturedCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::{LighthouseResult, read_config, run_configured_lighthouse};
    use crate::command_output::{CapturedCommand, CapturedCommandOptions};
    use std::fs;
    use tempfile::tempdir;

    fn output(exit_code: i32, stdout: &str) -> CapturedCommand {
        CapturedCommand {
            exit_code,
            stdout: stdout.into(),
            stderr: String::new(),
            timed_out: false,
            launch_error_code: None,
            stdout_truncated: false,
            stderr_truncated: false,
        }
    }

    #[test]
    fn lighthouse_is_opt_in_and_rejects_unsafe_or_invalid_urls() {
        let project = tempdir().expect("project directory");
        assert!(
            run_configured_lighthouse(project.path(), &|_: &CapturedCommandOptions| unreachable!())
                .expect("unconfigured")
                .is_none()
        );
        for config in [
            r#"{"lighthouse":{"url":"file:///etc/passwd"}}"#,
            r#"{"lighthouse":{"url":"https://user:secret@example.test/"}}"#,
            r#"{"lighthouse":{"url":"https://example.test/","timeoutMs":999}}"#,
        ] {
            fs::write(project.path().join(".software-factory.json"), config).expect("config");
            assert!(read_config(project.path()).is_err());
        }
    }

    #[test]
    fn audit_uses_offline_npm_execution_and_summarizes_findings() {
        let project = tempdir().expect("project directory");
        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"lighthouse":{"url":"https://example.test/page","timeoutMs":2000}}"#,
        )
        .expect("config");
        let report = r#"{"categories":{"accessibility":{"score":0.997},"performance":{"score":0.82},"seo":{"score":1},"best-practices":{"score":0.5}},"audits":{"a":{"score":0,"title":"Low contrast"},"b":{"score":0.5,"scoreDisplayMode":"informational","title":"Ignored"},"c":{"score":0.7,"description":"Missing label"}}}"#;
        let result =
            run_configured_lighthouse(project.path(), &|command: &CapturedCommandOptions| {
                assert_eq!(command.file.to_string_lossy(), "npm");
                assert_eq!(
                    command.args,
                    [
                        "exec",
                        "--offline",
                        "--",
                        "lighthouse",
                        "https://example.test/page",
                        "--output=json",
                        "--chrome-flags=--headless --no-sandbox"
                    ]
                );
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, 2000);
                assert_eq!(command.max_output_bytes, 4 * 1024 * 1024);
                Ok(output(0, report))
            })
            .expect("audit")
            .expect("configured result");
        assert_eq!(result, LighthouseResult {
            tool: "lighthouse",
            passed: true,
            summary: "Lighthouse audit completed: accessibility 100, performance 82, seo 100, best-practices 50; findings: Low contrast; Missing label".into(),
        });
    }

    #[test]
    fn audit_failures_and_bad_reports_are_not_silently_accepted() {
        let project = tempdir().expect("project directory");
        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"lighthouse":{"url":"http://localhost:3000"}}"#,
        )
        .expect("config");
        let failed = run_configured_lighthouse(project.path(), &|_: &CapturedCommandOptions| {
            Ok(output(1, "failure"))
        })
        .expect("failed audit")
        .expect("configured result");
        assert!(!failed.passed);
        assert!(
            run_configured_lighthouse(project.path(), &|_: &CapturedCommandOptions| Ok(output(
                0, "not-json"
            )))
            .unwrap_err()
            .contains("invalid JSON")
        );
        assert!(
            run_configured_lighthouse(project.path(), &|_: &CapturedCommandOptions| Ok(
                CapturedCommand {
                    timed_out: true,
                    ..output(124, "")
                }
            ))
            .unwrap_err()
            .contains("timed out")
        );
        assert!(
            run_configured_lighthouse(project.path(), &|_: &CapturedCommandOptions| Ok(
                CapturedCommand {
                    launch_error_code: Some("ENOENT".into()),
                    ..output(127, "")
                }
            ))
            .unwrap_err()
            .contains("not installed")
        );
    }
}
