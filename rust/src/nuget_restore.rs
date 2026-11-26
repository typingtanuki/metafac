//! Locked NuGet restore with checked-in source policy and bounded audit classification.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use crate::dotnet_commands::resolve_dotnet_target;
use crate::source_snapshot::working_tree_fingerprint;
use regex::Regex;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_OUTPUT_BYTES: u64 = 8 * 1024 * 1024;
#[derive(Clone, Debug)]
pub struct NugetRestoreOptions {
    pub repository_path: PathBuf,
    pub target_path: PathBuf,
    pub nuget_config_path: PathBuf,
    pub require_trusted_signers: bool,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NugetAuditStatus {
    Complete,
    Unavailable,
    NotRun,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NugetRestoreCommandRecord {
    pub operation: String,
    pub args: Vec<String>,
    pub exit_code: i32,
    pub output_file: PathBuf,
    pub line_count: usize,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NugetRestoreResult {
    pub target_path: String,
    pub nuget_config_path: String,
    pub sdk_version: Option<String>,
    pub package_source_count: usize,
    pub mapped_source_count: usize,
    pub audit_source_count: usize,
    pub signature_policy: String,
    pub trusted_signer_count: usize,
    pub commands: Vec<NugetRestoreCommandRecord>,
    pub restore_exit_code: Option<i32>,
    pub audit_status: NugetAuditStatus,
    pub vulnerability_warning_codes: Vec<String>,
    pub advisory_data_warning_codes: Vec<String>,
    pub outcome: String,
    pub passed: bool,
    pub source_fingerprint: String,
    pub source_stable: bool,
    pub summary: String,
}
#[derive(Clone, Debug)]
struct Policy {
    sources: usize,
    mapped: usize,
    audit: usize,
    signers: usize,
    enforced: bool,
}

pub fn create_nuget_restore_command(target: &str, config: &str) -> Result<Vec<String>, String> {
    if target.trim().is_empty() || target.starts_with('-') || target.contains('\0') {
        return Err("A .NET project or solution target is required".into());
    }
    if config.trim().is_empty() || config.starts_with('-') || config.contains('\0') {
        return Err("A NuGet configuration path is required".into());
    }
    Ok(vec![
        "restore".into(),
        target.into(),
        "--configfile".into(),
        config.into(),
        "--locked-mode".into(),
        "-p:NuGetAudit=true".into(),
        "-p:NuGetAuditMode=all".into(),
        "-p:NuGetAuditLevel=low".into(),
        "--verbosity".into(),
        "minimal".into(),
    ])
}
fn attrs(tag: &str) -> Vec<(String, String)> {
    let re =
        Regex::new(r#"(?is)([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap();
    re.captures_iter(tag)
        .filter_map(|c| {
            Some((
                c[1].to_ascii_lowercase(),
                c.get(2).or_else(|| c.get(3))?.as_str().to_owned(),
            ))
        })
        .collect()
}
fn attr<'a>(attributes: &'a [(String, String)], key: &str) -> Option<&'a str> {
    attributes
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}
fn config_policy(xml: &str, require_signers: bool) -> Result<Policy, String> {
    if xml.to_ascii_uppercase().contains("<!DOCTYPE") || xml.len() > MAX_CONFIG_BYTES as usize {
        return Err("NuGet configuration is invalid or uses a forbidden document type".into());
    }
    let tag_re = Regex::new(r"(?is)<\s*(/?)\s*([A-Za-z_:][A-Za-z0-9_.:-]*)([^>]*)>").unwrap();
    let mut stack: Vec<String> = Vec::new();
    let mut root = false;
    let mut sources = BTreeSet::new();
    let mut mapped = BTreeSet::new();
    let mut source_count = 0;
    let mut mappings = 0;
    let mut audits = 0;
    let mut signature = String::new();
    let mut signer_certificates: Vec<usize> = Vec::new();
    for cap in tag_re.captures_iter(xml) {
        let closing = &cap[1] == "/";
        let name = cap[2].to_ascii_lowercase();
        let tail = &cap[3];
        if closing {
            if stack.pop().as_deref() != Some(name.as_str()) {
                return Err("NuGet configuration is invalid XML".into());
            }
            continue;
        }
        let path = if stack.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", stack.join("/"), name)
        };
        let a = attrs(tail);
        if stack.len() == 0 {
            root = name == "configuration";
            if !root {
                return Err("NuGet configuration must have a configuration root element".into());
            }
        }
        match path.as_str() {
            "configuration/packagesources/add" => {
                let key = attr(&a, "key").unwrap_or("").trim().to_ascii_lowercase();
                let value = attr(&a, "value").unwrap_or("").trim();
                if key.is_empty() || value.is_empty() {
                    return Err(
                        "NuGet package source entries require key and value attributes".into(),
                    );
                }
                sources.insert(key);
                source_count += 1;
            }
            "configuration/packagesourcemapping/packagesource" => {
                let key = attr(&a, "key").unwrap_or("").trim().to_ascii_lowercase();
                if key.is_empty() {
                    return Err("NuGet package source mappings require a source key".into());
                }
                mapped.insert(key);
            }
            "configuration/packagesourcemapping/packagesource/package" => {
                if attr(&a, "pattern").unwrap_or("").trim().is_empty() {
                    return Err("NuGet package source mappings require package patterns".into());
                }
                mappings += 1;
            }
            "configuration/auditsources/add" => {
                if attr(&a, "key").unwrap_or("").trim().is_empty()
                    || attr(&a, "value").unwrap_or("").trim().is_empty()
                {
                    return Err(
                        "NuGet audit source entries require key and value attributes".into(),
                    );
                }
                audits += 1;
            }
            "configuration/config/add" => {
                if attr(&a, "key")
                    .unwrap_or("")
                    .eq_ignore_ascii_case("signaturevalidationmode")
                {
                    signature = attr(&a, "value").unwrap_or("").to_ascii_lowercase();
                }
            }
            "configuration/trustedsigners/author" | "configuration/trustedsigners/repository" => {
                if attr(&a, "name").unwrap_or("").trim().is_empty() {
                    return Err("NuGet trusted signer entries require a name".into());
                }
                if name == "repository"
                    && !attr(&a, "serviceindex")
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .starts_with("https://")
                {
                    return Err(
                        "NuGet trusted repository signers require an HTTPS serviceIndex".into(),
                    );
                }
                signer_certificates.push(0);
            }
            "configuration/trustedsigners/author/certificate"
            | "configuration/trustedsigners/repository/certificate" => {
                let algorithm = attr(&a, "hashalgorithm").unwrap_or("").to_ascii_uppercase();
                let fingerprint = attr(&a, "fingerprint").unwrap_or("");
                let expected = match algorithm.as_str() {
                    "SHA256" => 64,
                    "SHA384" => 96,
                    "SHA512" => 128,
                    _ => 0,
                };
                if expected == 0
                    || fingerprint.len() != expected
                    || !fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("NuGet trusted signer certificates require a matching SHA-256, SHA-384, or SHA-512 fingerprint".into());
                }
                let count = signer_certificates
                    .last_mut()
                    .ok_or("NuGet trusted signer certificate has no signer")?;
                *count += 1;
            }
            _ => {}
        }
        if !tail.trim_end().ends_with('/') {
            stack.push(name);
            if stack.len() > 32 {
                return Err("NuGet configuration XML nesting exceeds the safety limit".into());
            }
        }
    }
    if !root || !stack.is_empty() {
        return Err("NuGet configuration is invalid XML".into());
    }
    if source_count == 0 {
        return Err("NuGet configuration must declare package sources".into());
    }
    if mapped.is_empty() || mappings == 0 {
        return Err(
            "NuGet configuration must declare package source mappings with package patterns".into(),
        );
    }
    if mapped.iter().any(|s| !sources.contains(s)) {
        return Err("NuGet package source mappings must reference declared package sources".into());
    }
    if audits == 0 {
        return Err("NuGet configuration must declare explicit audit sources".into());
    }
    let enforced = signature == "require"
        && !signer_certificates.is_empty()
        && signer_certificates.iter().all(|count| *count > 0);
    if signature == "require" && !enforced || require_signers && !enforced {
        return Err("NuGet trusted signer enforcement requires signatureValidationMode=require and trusted signers with valid certificate fingerprints".into());
    }
    Ok(Policy {
        sources: source_count,
        mapped: mapped.len(),
        audit: audits,
        signers: signer_certificates.len(),
        enforced,
    })
}
fn supports_audit(version: &str) -> bool {
    let parts: Vec<_> = version.trim().split('.').collect();
    if parts.len() != 3 {
        return false;
    }
    let parsed: Option<Vec<u64>> = parts.iter().map(|p| p.parse().ok()).collect();
    match parsed {
        Some(v) => v[0] > 9 || (v[0] == 9 && (v[1] > 0 || (v[1] == 0 && v[2] >= 100))),
        None => false,
    }
}
fn summarize(outcome: &str, vuln: &[String], advisory: &[String], exit: Option<i32>) -> String {
    match outcome {
        "audit-unavailable" => format!("NuGet advisory data unavailable ({})", advisory.join(", ")),
        "vulnerabilities-found" => format!(
            "NuGet reported vulnerability warnings ({})",
            vuln.join(", ")
        ),
        "restore-failed" => format!("NuGet locked restore failed (exit {})", exit.unwrap_or(-1)),
        "unsupported-sdk" => "NuGet audit sources require .NET SDK 9.0.100 or later".into(),
        "tool-error" => "The .NET SDK command could not be run".into(),
        "invalid-output" => "NuGet command output could not be classified safely".into(),
        "source-changed" => "NuGet restore changed repository source files".into(),
        _ => "NuGet locked restore completed with no reported vulnerabilities".into(),
    }
}
fn diagnostic_codes(output: &str, valid: &[&str]) -> Vec<String> {
    let re = Regex::new(r"(?i)(?:warning|error)\s+(NU190[0-5])\s*:").unwrap();
    let found: BTreeSet<_> = re
        .captures_iter(output)
        .map(|c| c[1].to_ascii_uppercase())
        .filter(|c| valid.contains(&c.as_str()))
        .collect();
    found.into_iter().collect()
}
fn read_output(path: &Path) -> Result<String, String> {
    let meta =
        fs::metadata(path).map_err(|_| "NuGet command output could not be inspected".to_owned())?;
    if !meta.is_file() || meta.len() > MAX_OUTPUT_BYTES {
        return Err("NuGet command output exceeded safety limit".into());
    }
    fs::read_to_string(path).map_err(|_| "NuGet command output is not valid UTF-8".to_owned())
}
fn execute(
    args: Vec<String>,
    op: &str,
    root: &Path,
    timeout: u64,
    runner: &dyn CommandRunner,
    records: &mut Vec<NugetRestoreCommandRecord>,
) -> Result<(i32, String), String> {
    let result = runner
        .run(&CommandOutputOptions {
            file: PathBuf::from("dotnet"),
            args: args.clone(),
            cwd: root.to_path_buf(),
            tail_lines: Some(0),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|_| "tool-error".to_owned())?;
    records.push(NugetRestoreCommandRecord {
        operation: op.into(),
        args,
        exit_code: result.exit_code,
        output_file: result.output_file.clone(),
        line_count: result.line_count,
    });
    if result.timed_out || result.launch_error_code.is_some() {
        return Err("tool-error".into());
    }
    let output = read_output(&result.output_file).map_err(|_| "invalid-output".to_owned())?;
    Ok((result.exit_code, output))
}
pub fn run_nuget_restore(
    options: &NugetRestoreOptions,
    runner: &dyn CommandRunner,
) -> Result<NugetRestoreResult, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required for NuGet restore".into());
    }
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1000..=DEFAULT_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "NuGet restore timeout must be between 1000 and {DEFAULT_TIMEOUT_MS} milliseconds"
        ));
    }
    let target = resolve_dotnet_target(&options.repository_path, &options.target_path)?;
    let config_path = &options.nuget_config_path;
    if config_path.as_os_str().is_empty()
        || config_path.is_absolute()
        || config_path.to_string_lossy().contains('\0')
        || config_path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(
            "nugetConfigPath must be a repository-relative path without parent traversal".into(),
        );
    }
    let config = target.repository_root.join(config_path);
    let meta = fs::symlink_metadata(&config).map_err(|_| {
        "NuGet configuration must be a regular file within the 1 MiB size limit".to_owned()
    })?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_CONFIG_BYTES {
        return Err(
            "NuGet configuration must be a regular file within the 1 MiB size limit".into(),
        );
    }
    let canonical = config
        .canonicalize()
        .map_err(|_| "NuGet configuration could not be resolved".to_owned())?;
    if !canonical.starts_with(&target.repository_root) {
        return Err("nugetConfigPath must resolve inside the repository".into());
    }
    let text = fs::read_to_string(&canonical)
        .map_err(|_| "NuGet configuration is invalid XML".to_owned())?;
    let policy = config_policy(&text, options.require_trusted_signers)?;
    let config_relative = canonical
        .strip_prefix(&target.repository_root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    let fingerprint = working_tree_fingerprint(&target.repository_root)?;
    let mut commands = Vec::new();
    let mut outcome: String;
    let mut sdk = None;
    let mut restore_exit = None;
    let mut audit = NugetAuditStatus::NotRun;
    let mut vulnerabilities = Vec::new();
    let mut advisories = Vec::new();
    match execute(
        vec!["--version".into()],
        "sdk-version",
        &target.repository_root,
        timeout,
        runner,
        &mut commands,
    ) {
        Err(reason) => outcome = reason,
        Ok((code, output)) => {
            if code != 0 {
                outcome = "tool-error".into()
            } else {
                let version = output.trim().to_owned();
                sdk = Some(version.clone());
                if !supports_audit(&version) {
                    outcome = "unsupported-sdk".into()
                } else {
                    let args = create_nuget_restore_command(
                        &target.target.to_string_lossy(),
                        &canonical.to_string_lossy(),
                    )?;
                    match execute(
                        args,
                        "restore",
                        &target.repository_root,
                        timeout,
                        runner,
                        &mut commands,
                    ) {
                        Err(reason) => outcome = reason,
                        Ok((code, text)) => {
                            restore_exit = Some(code);
                            advisories = diagnostic_codes(&text, &["NU1900", "NU1905"]);
                            vulnerabilities =
                                diagnostic_codes(&text, &["NU1901", "NU1902", "NU1903", "NU1904"]);
                            if !advisories.is_empty() {
                                audit = NugetAuditStatus::Unavailable;
                                outcome = "audit-unavailable".into()
                            } else if code == 0 || !vulnerabilities.is_empty() {
                                audit = NugetAuditStatus::Complete;
                                outcome = if vulnerabilities.is_empty() {
                                    "clean"
                                } else {
                                    "vulnerabilities-found"
                                }
                                .into()
                            } else {
                                outcome = "restore-failed".into()
                            }
                        }
                    }
                }
            }
        }
    }
    let stable = working_tree_fingerprint(&target.repository_root)
        .map(|after| after == fingerprint)
        .unwrap_or(false);
    if !stable {
        outcome = "source-changed".into();
    }
    let summary = summarize(&outcome, &vulnerabilities, &advisories, restore_exit);
    Ok(NugetRestoreResult {
        target_path: target.target_path,
        nuget_config_path: config_relative,
        sdk_version: sdk,
        package_source_count: policy.sources,
        mapped_source_count: policy.mapped,
        audit_source_count: policy.audit,
        signature_policy: if policy.enforced {
            "enforced"
        } else {
            "not-required"
        }
        .into(),
        trusted_signer_count: policy.signers,
        commands,
        restore_exit_code: restore_exit,
        audit_status: audit,
        vulnerability_warning_codes: vulnerabilities,
        advisory_data_warning_codes: advisories,
        outcome: outcome.clone(),
        passed: outcome == "clean" && stable,
        source_fingerprint: fingerprint,
        source_stable: stable,
        summary,
    })
}
pub fn run_nuget_restore_system(
    options: &NugetRestoreOptions,
) -> Result<NugetRestoreResult, String> {
    run_nuget_restore(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::cell::RefCell;
    use tempfile::tempdir;
    const CONFIG: &str = "<configuration><packageSources><add key=\"nuget\" value=\"https://nuget.test\"/></packageSources><packageSourceMapping><packageSource key=\"nuget\"><package pattern=\"*\"/></packageSource></packageSourceMapping><auditSources><add key=\"nuget\" value=\"https://audit.test\"/></auditSources></configuration>";
    fn repo() -> tempfile::TempDir {
        let d = tempdir().unwrap();
        fs::write(d.path().join("App.csproj"), "x").unwrap();
        fs::write(d.path().join("NuGet.Config"), CONFIG).unwrap();
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["config", "user.email", "a@b"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["config", "user.name", "a"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["add", "."])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-qm", "init"])
            .current_dir(d.path())
            .status()
            .unwrap();
        d
    }
    fn opts(d: &Path) -> NugetRestoreOptions {
        NugetRestoreOptions {
            repository_path: d.into(),
            target_path: "App.csproj".into(),
            nuget_config_path: "NuGet.Config".into(),
            require_trusted_signers: false,
            timeout_ms: None,
        }
    }
    #[test]
    fn restore_runs_locked_audit_and_classifies_vulnerability() {
        let d = repo();
        let logs = tempdir().unwrap();
        let invocations = RefCell::new(Vec::new());
        let runner = |o: &CommandOutputOptions| {
            invocations.borrow_mut().push(o.args.clone());
            let text = if o.args.first().unwrap() == "--version" {
                "9.0.100"
            } else {
                "warning NU1902: vulnerable package"
            };
            let path = logs
                .path()
                .join(format!("out-{}.txt", invocations.borrow().len()));
            fs::write(&path, text).unwrap();
            Ok(CommandOutput {
                exit_code: 0,
                output_file: path,
                line_count: 1,
                tail: vec![],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let result = run_nuget_restore(&opts(d.path()), &runner).unwrap();
        assert_eq!(result.outcome, "vulnerabilities-found");
        assert_eq!(result.vulnerability_warning_codes, vec!["NU1902"]);
        assert_eq!(invocations.borrow().len(), 2);
    }
    #[test]
    fn rejects_missing_source_mapping_before_command() {
        let d = repo();
        fs::write(d.path().join("NuGet.Config"),"<configuration><packageSources><add key=\"a\" value=\"x\"/></packageSources><auditSources><add key=\"a\" value=\"x\"/></auditSources></configuration>").unwrap();
        let called = std::cell::Cell::new(false);
        let runner = |_: &CommandOutputOptions| {
            called.set(true);
            unreachable!()
        };
        assert!(run_nuget_restore(&opts(d.path()), &runner).is_err());
        assert!(!called.get());
    }
    #[test]
    fn command_uses_locked_mode_and_explicit_audit() {
        let args = create_nuget_restore_command("App.csproj", "NuGet.Config").unwrap();
        assert!(args.contains(&"--locked-mode".into()));
        assert!(args.contains(&"-p:NuGetAuditMode=all".into()));
        assert!(create_nuget_restore_command("-bad", "NuGet.Config").is_err());
    }
}
