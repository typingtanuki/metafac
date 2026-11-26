use crate::command_output::{CapturedCommandOptions, CapturedCommandRunner};
use crate::go_commands::resolve_go_workspace;
use serde_json::Value;
use std::path::Path;

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GoModuleError {
    InvalidInput(String),
    Workspace(String),
    Execution(String),
    MalformedOutput,
}
impl std::fmt::Display for GoModuleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput(s) | Self::Workspace(s) | Self::Execution(s) => f.write_str(s),
            Self::MalformedOutput => {
                f.write_str("Go returned malformed module privacy configuration")
            }
        }
    }
}
impl std::error::Error for GoModuleError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoModuleIntegrityResult {
    pub passed: bool,
    pub check: &'static str,
    pub publisher_verification: &'static str,
    pub summary: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoProxy {
    pub kind: &'static str,
    pub fallback: &'static str,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoModulePrivacySettings {
    pub private_patterns_configured: bool,
    pub private_pattern_count: usize,
    pub proxy_bypass: &'static str,
    pub checksum_bypass: &'static str,
    pub checksum_database: &'static str,
    pub proxies: Vec<GoProxy>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoModulePrivacyResult {
    pub check: &'static str,
    pub settings: GoModulePrivacySettings,
    pub summary: &'static str,
}
#[derive(Clone, Debug)]
pub struct GoModuleOptions {
    pub repository_path: std::path::PathBuf,
    pub workspace_path: Option<std::path::PathBuf>,
    pub timeout_ms: Option<u64>,
}

fn timeout_option(timeout: Option<u64>) -> Result<u64, GoModuleError> {
    let value = timeout.unwrap_or(DEFAULT_TIMEOUT_MS);
    if value == 0 || value > DEFAULT_TIMEOUT_MS {
        return Err(GoModuleError::InvalidInput(
            "timeoutMs must be an integer between 1 and 300000".into(),
        ));
    }
    Ok(value)
}
fn execute(
    runner: &dyn CapturedCommandRunner,
    cwd: &Path,
    args: Vec<String>,
    timeout: u64,
) -> Result<crate::command_output::CapturedCommand, GoModuleError> {
    runner
        .run(&CapturedCommandOptions {
            file: "go".into(),
            args,
            cwd: cwd.into(),
            timeout_ms: timeout,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| GoModuleError::Execution("Go command could not be executed".into()))
}
fn string_setting<'a>(env: &'a Value, name: &str) -> Option<&'a str> {
    env.get(name).and_then(Value::as_str)
}
fn patterns(value: Option<&str>) -> Vec<&str> {
    value
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}
fn proxy_entries(value: Option<&str>) -> Vec<GoProxy> {
    let Some(value) = value.filter(|v| !v.is_empty()) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    let mut pieces = value.split(|c| c == ',' || c == '|').peekable();
    while let Some(raw) = pieces.next() {
        let trimmed = raw.trim();
        let delimiter = value
            .get(raw.as_ptr() as usize - value.as_ptr() as usize + raw.len()..)
            .and_then(|s| s.chars().next());
        let kind = if trimmed == "direct" {
            "direct"
        } else if trimmed == "off" {
            "off"
        } else if trimmed.to_ascii_lowercase().starts_with("http://")
            || trimmed.to_ascii_lowercase().starts_with("https://")
            || trimmed.to_ascii_lowercase().starts_with("file://")
        {
            "proxy"
        } else {
            "invalid"
        };
        result.push(GoProxy {
            kind,
            fallback: match delimiter {
                Some('|') => "any-error",
                Some(',') => "404/410-only",
                _ => "none",
            },
        });
    }
    result
}

pub fn run_go_module_integrity_check(
    options: &GoModuleOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<GoModuleIntegrityResult, GoModuleError> {
    let ws = resolve_go_workspace(&options.repository_path, options.workspace_path.as_deref())
        .map_err(GoModuleError::Workspace)?;
    let timeout = timeout_option(options.timeout_ms)?;
    let result = match execute(
        runner,
        &ws.workspace_root,
        vec!["mod".into(), "verify".into()],
        timeout,
    ) {
        Ok(r) => r,
        Err(_) => {
            return Ok(GoModuleIntegrityResult {
                passed: false,
                check: "module-cache-integrity",
                publisher_verification: "not-assessed",
                summary: "Go module cache verification could not be executed".into(),
            });
        }
    };
    let passed = !result.stdout_truncated
        && !result.timed_out
        && result.launch_error_code.is_none()
        && result.exit_code == 0
        && result.stdout.lines().any(|l| l == "all modules verified");
    let summary = if result.timed_out {
        "Go module cache verification timed out"
    } else if result.launch_error_code.is_some() {
        "Go executable is unavailable"
    } else if passed {
        "Go module cache contents verified"
    } else {
        "Go module cache verification failed or returned unrecognized output"
    };
    Ok(GoModuleIntegrityResult {
        passed,
        check: "module-cache-integrity",
        publisher_verification: "not-assessed",
        summary: summary.into(),
    })
}

pub fn inspect_go_module_privacy(
    options: &GoModuleOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<GoModulePrivacyResult, GoModuleError> {
    let ws = resolve_go_workspace(&options.repository_path, options.workspace_path.as_deref())
        .map_err(GoModuleError::Workspace)?;
    let timeout = timeout_option(options.timeout_ms)?;
    let args = [
        "env",
        "-json",
        "GOPRIVATE",
        "GONOPROXY",
        "GONOSUMDB",
        "GOPROXY",
        "GOSUMDB",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    let output = execute(runner, &ws.workspace_root, args, timeout).map_err(|_| {
        GoModuleError::Execution("Go module privacy configuration could not be inspected".into())
    })?;
    if output.stdout_truncated
        || output.timed_out
        || output.launch_error_code.is_some()
        || output.exit_code != 0
    {
        return Err(GoModuleError::Execution(
            "Go module privacy configuration could not be inspected".into(),
        ));
    }
    let env: Value =
        serde_json::from_str(&output.stdout).map_err(|_| GoModuleError::MalformedOutput)?;
    let names = ["GOPRIVATE", "GONOPROXY", "GONOSUMDB", "GOPROXY", "GOSUMDB"];
    if !env.is_object()
        || names.iter().any(|key| string_setting(&env, key).is_none())
        || env.as_object().unwrap().values().any(|v| !v.is_string())
    {
        return Err(GoModuleError::MalformedOutput);
    }
    let private = patterns(string_setting(&env, "GOPRIVATE"));
    let proxy_bypass = if !patterns(string_setting(&env, "GONOPROXY")).is_empty() {
        "GONOPROXY"
    } else if !private.is_empty() {
        "GOPRIVATE-default"
    } else {
        "none"
    };
    let checksum_bypass = if !patterns(string_setting(&env, "GONOSUMDB")).is_empty() {
        "GONOSUMDB"
    } else if !private.is_empty() {
        "GOPRIVATE-default"
    } else {
        "none"
    };
    let gosumdb = string_setting(&env, "GOSUMDB").unwrap();
    let checksum_database = if gosumdb.is_empty() || gosumdb == "sum.golang.org" {
        "default"
    } else if gosumdb == "off" {
        "disabled"
    } else {
        "custom"
    };
    Ok(GoModulePrivacyResult {
        check: "module-privacy-configuration",
        settings: GoModulePrivacySettings {
            private_patterns_configured: !private.is_empty(),
            private_pattern_count: private.len(),
            proxy_bypass,
            checksum_bypass,
            checksum_database,
            proxies: proxy_entries(string_setting(&env, "GOPROXY")),
        },
        summary: "Go module privacy configuration summarized; raw patterns, proxy endpoints, and credentials are not returned",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::CapturedCommand;
    fn runner(stdout: &'static str, code: i32) -> impl CapturedCommandRunner {
        move |_: &CapturedCommandOptions| {
            Ok(CapturedCommand {
                exit_code: code,
                stdout: stdout.into(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        }
    }
    #[test]
    fn privacy_classification_sanitizes_values() {
        let raw = r#"{"GOPRIVATE":"secret.example,*.team","GONOPROXY":"","GONOSUMDB":"x","GOPROXY":"https://alice:pw@host|https://backup,direct,off","GOSUMDB":"sum.golang.org"}"#;
        let dir = tempfile::tempdir().unwrap();
        let result = inspect_go_module_privacy(
            &GoModuleOptions {
                repository_path: dir.path().into(),
                workspace_path: None,
                timeout_ms: None,
            },
            &runner(raw, 0),
        )
        .unwrap();
        assert_eq!(result.settings.private_pattern_count, 2);
        assert_eq!(result.settings.proxy_bypass, "GOPRIVATE-default");
        assert_eq!(result.settings.checksum_bypass, "GONOSUMDB");
        let safe = format!("{result:?}");
        assert!(
            !safe.contains("secret.example") && !safe.contains("alice") && !safe.contains("pw")
        );
        assert_eq!(
            result
                .settings
                .proxies
                .iter()
                .map(|p| (p.kind, p.fallback))
                .collect::<Vec<_>>(),
            [
                ("proxy", "any-error"),
                ("proxy", "404/410-only"),
                ("direct", "404/410-only"),
                ("off", "none")
            ]
        );
    }
    #[test]
    fn integrity_requires_recognized_success_output() {
        let dir = tempfile::tempdir().unwrap();
        let options = GoModuleOptions {
            repository_path: dir.path().into(),
            workspace_path: None,
            timeout_ms: None,
        };
        assert!(
            run_go_module_integrity_check(&options, &runner("all modules verified\n", 0))
                .unwrap()
                .passed
        );
        assert!(
            !run_go_module_integrity_check(&options, &runner("", 0))
                .unwrap()
                .passed
        );
        assert!(timeout_option(Some(300_001)).is_err());
    }
}
