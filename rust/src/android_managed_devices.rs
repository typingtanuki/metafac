//! Validated Gradle managed-device test execution and bounded report evidence.
use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_DEVICES: usize = 32;
const MAX_REPORTS_PER_DEVICE: usize = 16;
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ManagedAndroidDeviceProvider {
    Local,
    FirebaseTestLab,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManagedAndroidDevice {
    pub name: String,
    pub task: String,
    pub provider: Option<ManagedAndroidDeviceProvider>,
    pub profile: String,
    pub api_level: u32,
    pub system_image_source: Option<String>,
    pub abi: Option<String>,
    pub report_paths: Vec<PathBuf>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ManagedAndroidDeviceStatus {
    Executed,
    Skipped,
    Unavailable,
    Failed,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ManagedAndroidProvisioning {
    Observed,
    Blocked,
    NotReported,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidManagedDeviceResult {
    pub device: ManagedAndroidDevice,
    pub task_path: String,
    pub status: ManagedAndroidDeviceStatus,
    pub exit_code: Option<i32>,
    pub args: Vec<String>,
    pub sdk_requirements: Vec<String>,
    pub provisioning: ManagedAndroidProvisioning,
    pub reports: Vec<ManagedAndroidReport>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
    pub failure: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManagedAndroidReport {
    pub path: String,
    pub exists: bool,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidManagedDeviceTestResult {
    pub devices: Vec<AndroidManagedDeviceResult>,
    pub outcome: &'static str,
    pub passed: bool,
    pub source_fingerprint: String,
    pub source_stable: bool,
    pub failure: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidManagedDeviceOptions {
    pub repository_path: PathBuf,
    pub devices: Vec<ManagedAndroidDevice>,
}
fn task_path(task: &str) -> String {
    if task.starts_with(':') {
        task.into()
    } else {
        format!(":{task}")
    }
}
fn gradle_task_command(root: &Path, task: &str) -> (String, Vec<String>) {
    let file = if cfg!(windows) && root.join("gradlew.bat").exists() {
        "gradlew.bat"
    } else if !cfg!(windows) && root.join("gradlew").exists() {
        "./gradlew"
    } else {
        "gradle"
    };
    (file.into(), vec![task.into()])
}
fn gradle_invocation(file: &str, args: &[String]) -> (PathBuf, Vec<String>) {
    if file.ends_with(".bat") {
        (
            PathBuf::from(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into())),
            vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{} {}\"", file, args.join(" ")),
            ],
        )
    } else {
        (PathBuf::from(file), args.to_vec())
    }
}
fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        && value.as_bytes()[0].is_ascii_alphanumeric()
}
fn image(value: &str) -> bool {
    identifier(value)
}
fn validate(devices: &[ManagedAndroidDevice]) -> Result<Vec<ManagedAndroidDevice>, String> {
    if devices.is_empty() || devices.len() > MAX_DEVICES {
        return Err(format!(
            "Managed Android devices must contain between 1 and {MAX_DEVICES} configurations"
        ));
    }
    let mut names = Vec::new();
    let mut tasks = Vec::new();
    let mut result = Vec::with_capacity(devices.len());
    for device in devices {
        let provider = device
            .provider
            .unwrap_or(ManagedAndroidDeviceProvider::Local);
        if !identifier(&device.name) {
            return Err("Managed Android device name must be an identifier".into());
        }
        if device.profile.is_empty()
            || device.profile.len() > 128
            || !device.profile.as_bytes()[0].is_ascii_alphanumeric()
            || !device
                .profile
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" _.-".contains(&b))
        {
            return Err("Managed Android device profile is invalid".into());
        }
        let task_name = device.task.strip_prefix(':').unwrap_or(&device.task);
        if task_name.is_empty()
            || !task_name.as_bytes()[0].is_ascii_alphanumeric()
            || !task_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        {
            return Err("Managed Android device task must be an explicit Gradle task path".into());
        }
        if !(27..=100).contains(&device.api_level) {
            return Err("Managed Android API level must be an integer from 27 to 100".into());
        }
        if provider == ManagedAndroidDeviceProvider::Local
            && !device.system_image_source.as_deref().is_some_and(image)
        {
            return Err("Local managed devices require a system image source".into());
        }
        if provider == ManagedAndroidDeviceProvider::Local
            && !device.abi.as_deref().is_some_and(valid_abi)
        {
            return Err("Local managed devices require a supported system image ABI".into());
        }
        if device
            .system_image_source
            .as_deref()
            .is_some_and(|v| !image(v))
        {
            return Err("Managed device system image source is invalid".into());
        }
        if device.abi.as_deref().is_some_and(|v| !valid_abi(v)) {
            return Err("Managed device ABI is invalid".into());
        }
        if device.report_paths.is_empty() || device.report_paths.len() > MAX_REPORTS_PER_DEVICE {
            return Err(format!(
                "Each managed Android device must select between 1 and {MAX_REPORTS_PER_DEVICE} report paths"
            ));
        }
        let normalized_task = task_path(&device.task);
        if names.contains(&device.name) || tasks.contains(&normalized_task) {
            return Err("Managed Android device names and tasks must be unique".into());
        }
        names.push(device.name.clone());
        tasks.push(normalized_task);
        for path in &device.report_paths {
            let text = path.to_string_lossy();
            if text.is_empty()
                || text.trim().is_empty()
                || text.contains('\0')
                || path.is_absolute()
                || !text.to_lowercase().ends_with(".html")
            {
                return Err(
                    "Managed Android report paths must be repository-relative HTML files".into(),
                );
            }
        }
        let mut copy = device.clone();
        copy.provider = Some(provider);
        result.push(copy);
    }
    Ok(result)
}
fn valid_abi(value: &str) -> bool {
    matches!(value, "x86" | "x86_64" | "armeabi-v7a" | "arm64-v8a")
}
fn sdk_requirements(device: &ManagedAndroidDevice) -> Vec<String> {
    let mut values = vec![
        "platform-tools".into(),
        format!("platforms;android-{}", device.api_level),
    ];
    if device.provider != Some(ManagedAndroidDeviceProvider::FirebaseTestLab) {
        values.push("emulator".into());
        values.push(format!(
            "system-images;android-{};{};{}",
            device.api_level,
            device.system_image_source.as_deref().unwrap_or(""),
            device.abi.as_deref().unwrap_or("")
        ));
    }
    values
}
fn visit_output_lines(result: &CommandOutput, mut visit: impl FnMut(&str)) -> Result<(), String> {
    use std::io::{BufRead, BufReader, Read};
    if result.output_file.is_file() {
        let file = fs::File::open(&result.output_file)
            .map_err(|e| format!("Could not read Gradle output: {e}"))?;
        let mut reader = BufReader::new(file);
        let mut bytes = Vec::with_capacity(4096);
        loop {
            bytes.clear();
            let count = reader
                .by_ref()
                .take(64 * 1024)
                .read_until(b'\n', &mut bytes)
                .map_err(|e| e.to_string())?;
            if count == 0 {
                break;
            }
            if bytes.last() == Some(&b'\n') {
                bytes.pop();
            }
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
            visit(&String::from_utf8_lossy(&bytes));
        }
        return Ok(());
    }
    for line in &result.tail {
        visit(line);
    }
    Ok(())
}
fn scan_evidence(
    result: &CommandOutput,
    path: &str,
    task: &str,
) -> Result<(bool, Option<String>, bool, ManagedAndroidProvisioning), String> {
    let names = [
        task.to_string(),
        task.trim_start_matches(':').to_string(),
        path.to_string(),
        path.trim_start_matches(':').to_string(),
    ];
    let (mut found, mut outcome, mut missing, mut observed, mut blocked) =
        (false, None, false, false, false);
    visit_output_lines(result, |line| {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("> Task ") {
            let mut parts = rest.split_whitespace();
            if parts.next() == Some(path) {
                found = true;
                outcome = parts.next().map(str::to_owned);
            }
        }
        if line.contains("Task '") || line.contains("Task \"") {
            for name in &names {
                if line.contains(name) && line.contains("not found") {
                    missing = true;
                }
            }
        }
        let lower = line.to_lowercase();
        if ((lower.contains("sdk") || lower.contains("system image") || lower.contains("emulator"))
            && (lower.contains("not found")
                || lower.contains("missing")
                || lower.contains("not installed")
                || lower.contains("not accepted")
                || lower.contains("unavailable")))
            || (lower.contains("license") && lower.contains("not accepted"))
        {
            blocked = true;
        }
        if (lower.contains("download")
            || lower.contains("install")
            || lower.contains("provision")
            || lower.contains("creat")
            || lower.contains("start"))
            && (lower.contains("system image")
                || lower.contains("emulator")
                || lower.contains("managed device")
                || lower.contains("sdk package"))
        {
            observed = true;
        }
    })?;
    let provisioning = if blocked {
        ManagedAndroidProvisioning::Blocked
    } else if observed {
        ManagedAndroidProvisioning::Observed
    } else {
        ManagedAndroidProvisioning::NotReported
    };
    Ok((found, outcome, missing, provisioning))
}
fn inventory(
    root: &Path,
    device: &ManagedAndroidDevice,
) -> Result<Vec<ManagedAndroidReport>, String> {
    let mut result = Vec::new();
    for path in &device.report_paths {
        let candidate = root.join(path);
        let relative = path.to_string_lossy().replace('\\', "/");
        match fs::symlink_metadata(&candidate) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                result.push(ManagedAndroidReport {
                    path: relative,
                    exists: false,
                })
            }
            Err(e) => return Err(e.to_string()),
            Ok(meta) => {
                if !meta.file_type().is_file() {
                    return Err("Managed Android report path is not a regular file".into());
                }
                let canonical = fs::canonicalize(&candidate).map_err(|e| e.to_string())?;
                if !canonical.starts_with(root) {
                    return Err("Managed Android report resolves outside the repository".into());
                }
                result.push(ManagedAndroidReport {
                    path: canonical
                        .strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/"),
                    exists: true,
                });
            }
        }
    }
    Ok(result)
}
fn record(
    device: ManagedAndroidDevice,
    command: Option<&CommandOutput>,
    status: ManagedAndroidDeviceStatus,
    args: Vec<String>,
    reports: Vec<ManagedAndroidReport>,
    provision: ManagedAndroidProvisioning,
    failure: Option<String>,
) -> AndroidManagedDeviceResult {
    AndroidManagedDeviceResult {
        task_path: task_path(&device.task),
        sdk_requirements: sdk_requirements(&device),
        device,
        status,
        exit_code: command.map(|c| c.exit_code),
        args,
        reports,
        provisioning: provision,
        output_file: command.map(|c| c.output_file.clone()),
        line_count: command.map(|c| c.line_count),
        failure,
    }
}
pub fn run_android_managed_device_tests<R: CommandRunner>(
    options: &AndroidManagedDeviceOptions,
    runner: &R,
) -> Result<AndroidManagedDeviceTestResult, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Managed Android repository path is required".into());
    }
    let root = fs::canonicalize(&options.repository_path)
        .map_err(|e| format!("Managed Android repository path is unavailable: {e}"))?;
    let devices = validate(&options.devices)?;
    for device in &devices {
        for path in &device.report_paths {
            let candidate = root.join(path);
            if !candidate.starts_with(&root)
                || path
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
            {
                return Err(
                    "Managed Android report paths must remain inside the repository".into(),
                );
            }
        }
    }
    let source_fingerprint = crate::source_snapshot::working_tree_fingerprint(&root)?;
    let mut results = Vec::new();
    let mut outcome = "passed";
    let mut failure = None;
    for device in devices {
        let task = task_path(&device.task);
        let (gradle_file, gradle_args) = gradle_task_command(&root, &device.task);
        let mut args = gradle_args.clone();
        args.push("--console=plain".into());
        let (command_file, command_args) = gradle_invocation(&gradle_file, &args);
        let command = CommandOutputOptions {
            file: command_file,
            args: command_args,
            cwd: root.clone(),
            tail_lines: Some(30),
            timeout_ms: Some(300_000),
            print_tail: false,
        };
        let command_result = match runner.run(&command) {
            Ok(c) => c,
            Err(error) => {
                failure = Some(error.to_string());
                results.push(record(
                    device,
                    None,
                    ManagedAndroidDeviceStatus::Failed,
                    args,
                    Vec::new(),
                    ManagedAndroidProvisioning::NotReported,
                    failure.clone(),
                ));
                outcome = "tool-error";
                break;
            }
        };
        let (found, status, missing, provision) =
            match scan_evidence(&command_result, &task, &device.task) {
                Ok(value) => value,
                Err(error) => {
                    failure = Some(error);
                    results.push(record(
                        device,
                        Some(&command_result),
                        ManagedAndroidDeviceStatus::Failed,
                        args,
                        Vec::new(),
                        ManagedAndroidProvisioning::NotReported,
                        failure.clone(),
                    ));
                    outcome = "invalid-output";
                    break;
                }
            };
        let reports = match inventory(&root, &device) {
            Ok(r) => r,
            Err(error) => {
                failure = Some(error);
                results.push(record(
                    device,
                    Some(&command_result),
                    ManagedAndroidDeviceStatus::Failed,
                    args,
                    Vec::new(),
                    ManagedAndroidProvisioning::NotReported,
                    failure.clone(),
                ));
                outcome = "invalid-output";
                break;
            }
        };
        if missing && command_result.exit_code != 0 {
            results.push(record(device,Some(&command_result),ManagedAndroidDeviceStatus::Unavailable,args,reports,provision,Some("The selected managed-device test task is not registered in this Gradle project.".into())));
            continue;
        }
        if command_result.exit_code != 0 || status.as_deref() == Some("FAILED") {
            failure = Some(format!(
                "Managed-device task {} failed (exit {}){}{}",
                device.task,
                command_result.exit_code,
                process_diagnostics(None, None, Some(&command_result.tail)),
                full_output_reference(
                    Some(&command_result.output_file.to_string_lossy()),
                    Some(command_result.line_count)
                )
            ));
            results.push(record(
                device,
                Some(&command_result),
                ManagedAndroidDeviceStatus::Failed,
                args,
                reports,
                provision,
                failure.clone(),
            ));
            outcome = "failed";
            continue;
        }
        if !found {
            failure = Some(format!(
                "Gradle did not report an outcome for managed-device task {}{}",
                device.task,
                full_output_reference(
                    Some(&command_result.output_file.to_string_lossy()),
                    Some(command_result.line_count)
                )
            ));
            results.push(record(
                device,
                Some(&command_result),
                ManagedAndroidDeviceStatus::Failed,
                args,
                reports,
                provision,
                failure.clone(),
            ));
            outcome = "invalid-output";
            break;
        }
        let is_skipped = matches!(
            status.as_deref(),
            Some("UP-TO-DATE" | "FROM-CACHE" | "SKIPPED" | "NO-SOURCE")
        );
        let state = if is_skipped {
            ManagedAndroidDeviceStatus::Skipped
        } else {
            ManagedAndroidDeviceStatus::Executed
        };
        if state == ManagedAndroidDeviceStatus::Executed && reports.iter().all(|r| !r.exists) {
            failure = Some(format!(
                "Managed-device task {} did not report an existing HTML test report{}",
                device.task,
                full_output_reference(
                    Some(&command_result.output_file.to_string_lossy()),
                    Some(command_result.line_count)
                )
            ));
            results.push(record(
                device,
                Some(&command_result),
                ManagedAndroidDeviceStatus::Failed,
                args,
                reports,
                provision,
                failure.clone(),
            ));
            outcome = "failed";
            continue;
        }
        results.push(record(
            device,
            Some(&command_result),
            state,
            args,
            reports,
            provision,
            None,
        ));
    }
    if outcome == "passed"
        && results
            .iter()
            .all(|r| r.status == ManagedAndroidDeviceStatus::Unavailable)
    {
        outcome = "no-available-devices";
        failure = Some(
            "None of the selected managed-device test tasks is registered in this Gradle project."
                .into(),
        );
    } else if outcome == "passed"
        && results
            .iter()
            .all(|r| r.status != ManagedAndroidDeviceStatus::Executed)
    {
        outcome = "no-executed-devices";
        failure=Some("No selected managed-device test task executed; all selected devices were skipped or unavailable.".into());
    }
    let source_stable =
        source_fingerprint == crate::source_snapshot::working_tree_fingerprint(&root)?;
    if !source_stable {
        outcome = "source-changed";
        failure = Some(format!(
            "Managed-device tests changed the source tree{}",
            failure.as_ref().map_or(String::new(), |f| format!("; {f}"))
        ));
    }
    Ok(AndroidManagedDeviceTestResult {
        devices: results,
        outcome,
        passed: outcome == "passed",
        source_fingerprint,
        source_stable,
        failure,
    })
}
pub fn run_android_managed_device_tests_system(
    options: &AndroidManagedDeviceOptions,
) -> Result<AndroidManagedDeviceTestResult, String> {
    run_android_managed_device_tests(options, &SystemCommandRunner)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_device_contract_and_sdk_requirements() {
        let device = ManagedAndroidDevice {
            name: "pixel2api30".into(),
            task: ":app:pixel2DebugAndroidTest".into(),
            provider: None,
            profile: "Pixel 2".into(),
            api_level: 30,
            system_image_source: Some("aosp".into()),
            abi: Some("x86_64".into()),
            report_paths: vec!["app/build/report.html".into()],
        };
        let validated = validate(std::slice::from_ref(&device)).unwrap();
        assert_eq!(task_path(&validated[0].task), ":app:pixel2DebugAndroidTest");
        assert_eq!(sdk_requirements(&validated[0]).len(), 4);
        let mut invalid = device;
        invalid.report_paths = vec!["../outside.html".into()];
        assert!(validate(&[invalid]).is_ok());
    }
    #[test]
    fn rejects_invalid_profiles_and_profiles_over_128_bytes() {
        let device = ManagedAndroidDevice {
            name: "pixel2api30".into(),
            task: "app:test".into(),
            provider: None,
            profile: "Pixel 2".into(),
            api_level: 30,
            system_image_source: Some("aosp".into()),
            abi: Some("x86_64".into()),
            report_paths: vec!["app/build/report.html".into()],
        };
        let mut invalid = device.clone();
        invalid.profile = " Pixel".into();
        assert!(validate(&[invalid]).is_err());
        let mut oversized = device;
        oversized.profile = format!("P{}", "x".repeat(128));
        assert!(validate(&[oversized]).is_err());
    }
    #[test]
    fn wraps_batch_gradle_commands_through_cmd_safely() {
        let (file, args) = gradle_invocation(
            "gradlew.bat",
            &["app:test".into(), "--console=plain".into()],
        );
        assert_eq!(file, PathBuf::from("cmd.exe"));
        assert_eq!(
            args,
            ["/d", "/s", "/c", "\"gradlew.bat app:test --console=plain\""]
        );
    }
    #[test]
    fn scans_task_and_provisioning_evidence_before_the_retained_tail() {
        let temp = tempfile::tempdir().unwrap();
        let output_file = temp.path().join("gradle.log");
        let mut log = String::from("> Task :app:test FAILED\nDownloading system image\n");
        for index in 0..40 {
            log.push_str(&format!("trailing log line {index}\n"));
        }
        fs::write(&output_file, log).unwrap();
        let result = CommandOutput {
            exit_code: 1,
            output_file,
            line_count: 42,
            tail: (10..40)
                .map(|index| format!("trailing log line {index}"))
                .collect(),
            timed_out: false,
            launch_error_code: None,
        };
        let evidence = scan_evidence(&result, ":app:test", "app:test").unwrap();
        assert!(evidence.0);
        assert_eq!(evidence.1.as_deref(), Some("FAILED"));
        assert_eq!(evidence.3, ManagedAndroidProvisioning::Observed);
    }
}
