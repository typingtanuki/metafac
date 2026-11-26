//! Opt-in OSV-Scanner execution and vulnerability policy evaluation.

use crate::command_output::{
    CapturedCommand, CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SecurityScanPolicy {
    Blocking,
    Advisory,
}

#[derive(Clone, Debug)]
pub struct SecurityScanOptions {
    pub repository_path: PathBuf,
    pub policy: SecurityScanPolicy,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SecurityScanResult {
    pub tool: &'static str,
    pub policy: SecurityScanPolicy,
    pub passed: bool,
    pub vulnerability_count: usize,
    pub affected_package_count: usize,
    pub summary: String,
}

fn configuration_policy(repository_path: &Path) -> Result<Option<SecurityScanPolicy>, String> {
    let contents = match fs::read_to_string(repository_path.join(".software-factory.json")) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("Could not read .software-factory.json security scan configuration".into());
        }
    };
    let config: Value = serde_json::from_str(&contents)
        .map_err(|_| "Could not read .software-factory.json security scan configuration")?;
    let Some(config) = config.as_object() else {
        return Err(".software-factory.json must contain an object".into());
    };
    let Some(scan) = config.get("securityScan") else {
        return Ok(None);
    };
    let Some(scan) = scan.as_object() else {
        return Err("securityScan configuration must be an object".into());
    };
    if scan.get("provider").and_then(Value::as_str) != Some("osv-scanner") {
        return Err("securityScan.provider must be 'osv-scanner'".into());
    }
    match scan.get("policy").and_then(Value::as_str) {
        Some("blocking") => Ok(Some(SecurityScanPolicy::Blocking)),
        Some("advisory") => Ok(Some(SecurityScanPolicy::Advisory)),
        _ => Err("securityScan.policy must be 'blocking' or 'advisory'".into()),
    }
}

fn count_vulnerabilities(output: &str) -> Result<(usize, usize), String> {
    let value: Value =
        serde_json::from_str(output).map_err(|_| "OSV-Scanner returned invalid JSON".to_owned())?;
    let results = value
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| "OSV-Scanner returned an unsupported JSON result".to_owned())?;
    let mut vulnerability_ids = std::collections::HashSet::new();
    let mut affected_package_count = 0;
    for result in results {
        if !result.is_object() {
            return Err("OSV-Scanner returned an unsupported package result".into());
        }
        let packages = result
            .get("packages")
            .and_then(Value::as_array)
            .ok_or_else(|| "OSV-Scanner returned an unsupported package result".to_owned())?;
        for package in packages {
            if !package.is_object() {
                return Err("OSV-Scanner returned an unsupported package result".into());
            }
            let vulnerabilities: &[Value] = package
                .get("vulnerabilities")
                .map(|value| {
                    value.as_array().map(Vec::as_slice).ok_or_else(|| {
                        "OSV-Scanner returned an unsupported vulnerability result".to_owned()
                    })
                })
                .transpose()?
                .unwrap_or(&[]);
            let groups = package
                .get("groups")
                .map(|value| {
                    value.as_array().ok_or_else(|| {
                        "OSV-Scanner returned an unsupported vulnerability result".to_owned()
                    })
                })
                .transpose()?;
            let mut package_ids = std::collections::HashSet::new();
            if let Some(groups) = groups {
                for group in groups {
                    let ids = group.get("ids").and_then(Value::as_array).ok_or_else(|| {
                        "OSV-Scanner returned an unsupported vulnerability group".to_owned()
                    })?;
                    if ids.iter().any(|id| !id.is_string()) {
                        return Err(
                            "OSV-Scanner returned an unsupported vulnerability group".into()
                        );
                    }
                    if let Some(id) = ids
                        .first()
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                    {
                        package_ids.insert(id.to_owned());
                    }
                }
            } else {
                for vulnerability in vulnerabilities {
                    let id = vulnerability
                        .get("id")
                        .and_then(Value::as_str)
                        .ok_or_else(|| {
                            "OSV-Scanner returned an unsupported vulnerability".to_owned()
                        })?;
                    package_ids.insert(id.to_owned());
                }
            }
            if !package_ids.is_empty() {
                affected_package_count += 1;
                vulnerability_ids.extend(package_ids);
            }
        }
    }
    Ok((vulnerability_ids.len(), affected_package_count))
}

fn execute_scan(
    options: &SecurityScanOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<CapturedCommand, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    let timeout_ms = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Security scan timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    runner
        .run(&CapturedCommandOptions {
            file: "osv-scanner".into(),
            args: vec![
                "scan".into(),
                "source".into(),
                "-r".into(),
                ".".into(),
                "--format=json".into(),
            ],
            cwd: options.repository_path.clone(),
            timeout_ms,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|error| error.to_string())
}

/// Runs OSV-Scanner and enforces blocking or advisory vulnerability policy.
pub fn run_security_scan(
    options: &SecurityScanOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<SecurityScanResult, String> {
    let result = execute_scan(options, runner)?;
    if result.timed_out {
        return Err("OSV-Scanner timed out".into());
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err("osv-scanner is not installed".into());
    }
    if result.stdout_truncated || result.stderr_truncated {
        return Err("OSV-Scanner output exceeded the configured size limit".into());
    }
    if result.exit_code == 128 {
        return Err("OSV-Scanner found no supported dependency manifests or lockfiles".into());
    }
    if result.exit_code != 0 && result.exit_code != 1 {
        return Err(format!("OSV-Scanner failed (exit {})", result.exit_code));
    }
    let (vulnerability_count, affected_package_count) = count_vulnerabilities(&result.stdout)?;
    if (result.exit_code == 0) != (vulnerability_count == 0) {
        return Err("OSV-Scanner exit status did not match its JSON results".into());
    }
    let passed = options.policy == SecurityScanPolicy::Advisory || vulnerability_count == 0;
    let summary = if vulnerability_count == 0 {
        "osv-scanner found no known vulnerabilities".into()
    } else {
        format!(
            "osv-scanner found {vulnerability_count} vulnerability group(s) affecting {affected_package_count} package(s)"
        )
    };
    Ok(SecurityScanResult {
        tool: "osv-scanner",
        policy: options.policy,
        passed,
        vulnerability_count,
        affected_package_count,
        summary,
    })
}
/// Runs OSV-Scanner with the system process runner.
pub fn run_security_scan_system(
    options: &SecurityScanOptions,
) -> Result<SecurityScanResult, String> {
    run_security_scan(options, &SystemCapturedCommandRunner)
}

/// Applies configured repository policy with the system process runner.
pub fn run_configured_security_scan_system(
    repository_path: &Path,
) -> Result<Option<SecurityScanResult>, String> {
    run_configured_security_scan(repository_path, &SystemCapturedCommandRunner)
}

/// Runs OSV-Scanner only when a valid repository policy is configured.
pub fn run_configured_security_scan(
    repository_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<Option<SecurityScanResult>, String> {
    let Some(policy) = configuration_policy(repository_path)? else {
        return Ok(None);
    };
    let result = run_security_scan(
        &SecurityScanOptions {
            repository_path: repository_path.to_owned(),
            policy,
            timeout_ms: None,
        },
        runner,
    )?;
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::{
        SecurityScanOptions, SecurityScanPolicy, SecurityScanResult, run_configured_security_scan,
        run_security_scan,
    };
    use crate::command_output::{CapturedCommand, CapturedCommandOptions};
    use serde_json::json;
    use std::fs;
    use tempfile::tempdir;

    fn output(exit_code: i32, stdout: String) -> CapturedCommand {
        CapturedCommand {
            exit_code,
            stdout,
            stderr: String::new(),
            timed_out: false,
            launch_error_code: None,
            stdout_truncated: false,
            stderr_truncated: false,
        }
    }

    fn vulnerable_output() -> String {
        json!({"results":[{"packages":[
            {"vulnerabilities":[{"id":"GHSA-first"},{"id":"CVE-first"}],"groups":[{"ids":["GHSA-first","CVE-first"]}]},
            {"vulnerabilities":[{"id":"GHSA-second"}],"groups":[{"ids":["GHSA-second"]}]}
        ]}]}).to_string()
    }

    fn options(root: &std::path::Path, policy: SecurityScanPolicy) -> SecurityScanOptions {
        SecurityScanOptions {
            repository_path: root.to_owned(),
            policy,
            timeout_ms: None,
        }
    }

    #[test]
    fn scanning_is_opt_in_and_blocking_policy_reports_source_findings() {
        let project = tempdir().expect("project directory");
        let no_scan =
            run_configured_security_scan(project.path(), &|_: &CapturedCommandOptions| {
                unreachable!("unconfigured scan must not invoke the runner")
            })
            .expect("unconfigured scan");
        assert!(no_scan.is_none());

        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"securityScan":{"provider":"osv-scanner","policy":"blocking"}}"#,
        )
        .expect("security configuration");
        let result =
            run_configured_security_scan(project.path(), &|command: &CapturedCommandOptions| {
                assert_eq!(command.file.to_string_lossy(), "osv-scanner");
                assert_eq!(command.args, ["scan", "source", "-r", ".", "--format=json"]);
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, 120_000);
                Ok(output(1, vulnerable_output()))
            })
            .expect("configured scan")
            .expect("scan result");
        assert_eq!(
            result,
            SecurityScanResult {
                tool: "osv-scanner",
                policy: SecurityScanPolicy::Blocking,
                passed: false,
                vulnerability_count: 2,
                affected_package_count: 2,
                summary: "osv-scanner found 2 vulnerability group(s) affecting 2 package(s)".into(),
            }
        );
    }

    #[test]
    fn advisory_policy_reports_findings_without_blocking() {
        let project = tempdir().expect("project directory");
        let result = run_security_scan(
            &options(project.path(), SecurityScanPolicy::Advisory),
            &|_: &CapturedCommandOptions| Ok(output(1, vulnerable_output())),
        )
        .expect("advisory result");
        assert!(result.passed);
        assert_eq!(result.vulnerability_count, 2);
        assert_eq!(result.affected_package_count, 2);
    }

    #[test]
    fn clean_output_and_exit_status_must_agree() {
        let project = tempdir().expect("project directory");
        let clean = run_security_scan(
            &options(project.path(), SecurityScanPolicy::Blocking),
            &|_: &CapturedCommandOptions| Ok(output(0, r#"{"results":[{"packages":[]}]}"#.into())),
        )
        .expect("clean scan");
        assert!(clean.passed);
        assert_eq!(clean.vulnerability_count, 0);
        let error = run_security_scan(
            &options(project.path(), SecurityScanPolicy::Blocking),
            &|_: &CapturedCommandOptions| Ok(output(0, vulnerable_output())),
        )
        .unwrap_err();
        assert!(error.contains("exit status did not match"));
    }

    #[test]
    fn invalid_configuration_output_and_unavailable_scanner_fail_closed() {
        let project = tempdir().expect("project directory");
        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"securityScan":{"provider":"unknown","policy":"blocking"}}"#,
        )
        .expect("invalid security configuration");
        assert!(
            run_configured_security_scan(
                project.path(),
                &|_: &CapturedCommandOptions| unreachable!()
            )
            .unwrap_err()
            .contains("provider must be")
        );
        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"securityScan":{"provider":"osv-scanner","policy":"blocking"}}"#,
        )
        .expect("security configuration");
        assert!(
            run_configured_security_scan(project.path(), &|_: &CapturedCommandOptions| {
                Ok(CapturedCommand {
                    launch_error_code: Some("ENOENT".into()),
                    ..output(127, String::new())
                })
            })
            .unwrap_err()
            .contains("not installed")
        );
        for (result, expected) in [
            (output(0, "not-json".into()), "invalid JSON"),
            (
                output(128, "{}".into()),
                "no supported dependency manifests",
            ),
            (
                CapturedCommand {
                    stdout_truncated: true,
                    ..output(0, "{}".into())
                },
                "size limit",
            ),
        ] {
            assert!(
                run_security_scan(
                    &options(project.path(), SecurityScanPolicy::Blocking),
                    &|_: &CapturedCommandOptions| Ok(result.clone())
                )
                .unwrap_err()
                .contains(expected)
            );
        }
        assert!(
            run_security_scan(
                &SecurityScanOptions {
                    timeout_ms: Some(301_000),
                    ..options(project.path(), SecurityScanPolicy::Blocking)
                },
                &|_: &CapturedCommandOptions| unreachable!(),
            )
            .unwrap_err()
            .contains("timeout must be between")
        );
        assert!(
            run_security_scan(
                &options(project.path(), SecurityScanPolicy::Blocking),
                &|_: &CapturedCommandOptions| Ok(CapturedCommand {
                    timed_out: true,
                    ..output(124, String::new())
                }),
            )
            .unwrap_err()
            .contains("timed out")
        );
    }
}
