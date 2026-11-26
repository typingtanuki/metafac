//! Explicit-device Android instrumentation execution with authorization and evidence checks.
use crate::android_adb::{
    AndroidCommandResult, AndroidDeviceMutation, AndroidDeviceMutationAuthorizer,
    AndroidDeviceRunner, adb_command_failure, authorize_android_device_mutations, run_adb_command,
    select_connected_android_serials,
};
use std::path::PathBuf;

pub const DEFAULT_INSTRUMENTATION_TIMEOUT_MS: u64 = 300_000;
pub const MAX_INSTRUMENTATION_TIMEOUT_MS: u64 = 1_800_000;
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidInstrumentationOptions {
    pub repository_path: PathBuf,
    pub serials: Vec<String>,
    pub test_package: String,
    pub runner_class: String,
    pub test_class: String,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidInstrumentationDeviceResult {
    pub serial: String,
    pub status: &'static str,
    pub args: Vec<String>,
    pub exit_code: Option<i32>,
    pub tests_started: usize,
    pub instrumentation_code: Option<i32>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
    pub failure: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidInstrumentationResult {
    pub devices: Vec<AndroidInstrumentationDeviceResult>,
    pub outcome: &'static str,
    pub passed: bool,
    pub failure: Option<String>,
}
#[derive(Default)]
struct Evidence {
    tests_started: usize,
    instrumentation_code: Option<i32>,
    failed: bool,
}
fn valid_qualified(value: &str) -> bool {
    !value.is_empty()
        && value.split('.').all(|part| {
            let mut chars = part.chars();
            chars
                .next()
                .is_some_and(|c| c == '_' || c == '$' || c.is_ascii_alphabetic())
                && chars.all(|c| c == '_' || c == '$' || c.is_ascii_alphanumeric())
        })
}
fn validate(options: &AndroidInstrumentationOptions) -> Result<u64, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Android instrumentation repository path is required".into());
    }
    if !valid_qualified(&options.test_package) {
        return Err("Android test package must be a fully qualified package name".into());
    }
    if !valid_qualified(&options.runner_class) {
        return Err("Android instrumentation runner must be a fully qualified class name".into());
    }
    let mut filter = options.test_class.split('#');
    let class = filter.next().unwrap_or("");
    let method = filter.next();
    if !valid_qualified(class)
        || filter.next().is_some()
        || method.is_some_and(|v| {
            v.is_empty()
                || !v
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'$')
        })
    {
        return Err("Android instrumentation requires one fully qualified test class or class#method filter".into());
    }
    let timeout = options
        .timeout_ms
        .unwrap_or(DEFAULT_INSTRUMENTATION_TIMEOUT_MS);
    if !(1_000..=MAX_INSTRUMENTATION_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Android instrumentation timeout must be from 1000 to {MAX_INSTRUMENTATION_TIMEOUT_MS} ms"
        ));
    }
    Ok(timeout)
}
fn evidence(result: &AndroidCommandResult) -> Result<Evidence, String> {
    let mut found = Evidence::default();
    crate::android_adb::visit_command_output_lines(result, |line| {
        let line = line.trim();
        if let Some(value) = line.strip_prefix("INSTRUMENTATION_STATUS_CODE:") {
            if value.trim().parse::<i32>().ok() == Some(1) {
                found.tests_started += 1;
            }
            if value.trim().parse::<i32>().ok() == Some(-2) {
                found.failed = true;
            }
        }
        if let Some(value) = line.strip_prefix("INSTRUMENTATION_CODE:") {
            found.instrumentation_code = value.trim().parse().ok();
        }
        if line.contains("FAILURES!!!")
            || line.contains("INSTRUMENTATION_FAILED")
            || line.contains("shortMsg=")
        {
            found.failed = true;
        }
    })?;
    Ok(found)
}
fn record(
    serial: String,
    args: Vec<String>,
    command: Option<AndroidCommandResult>,
    evidence: Option<Evidence>,
    failure: Option<String>,
) -> AndroidInstrumentationDeviceResult {
    AndroidInstrumentationDeviceResult {
        serial,
        status: if failure.is_some() {
            "failed"
        } else {
            "passed"
        },
        args,
        exit_code: command.as_ref().map(|r| r.exit_code),
        tests_started: evidence.as_ref().map_or(0, |e| e.tests_started),
        instrumentation_code: evidence.and_then(|e| e.instrumentation_code),
        output_file: command.as_ref().and_then(|r| r.output_file.clone()),
        line_count: command.as_ref().and_then(|r| r.line_count),
        failure,
    }
}
pub fn run_android_instrumentation_tests<
    R: AndroidDeviceRunner,
    A: AndroidDeviceMutationAuthorizer,
>(
    options: &AndroidInstrumentationOptions,
    authorizer: &A,
    runner: &R,
) -> Result<AndroidInstrumentationResult, String> {
    let timeout = validate(options)?;
    let selected =
        select_connected_android_serials(&options.repository_path, &options.serials, runner)?;
    let requests: Vec<_> = selected
        .iter()
        .map(|serial| AndroidDeviceMutation::RunInstrumentation {
            serial: serial.clone(),
            test_package: options.test_package.clone(),
            runner_class: options.runner_class.clone(),
            test_class: options.test_class.clone(),
        })
        .collect();
    authorize_android_device_mutations(&requests, authorizer)?;
    let mut devices = Vec::with_capacity(selected.len());
    let mut outcome = "passed";
    let mut first_failure = None;
    for serial in selected {
        let args = vec![
            "-s".into(),
            serial.clone(),
            "shell".into(),
            "am".into(),
            "instrument".into(),
            "-w".into(),
            "-r".into(),
            "-e".into(),
            "class".into(),
            options.test_class.clone(),
            format!("{}/{}", options.test_package, options.runner_class),
        ];
        let mut command = None;
        let mut found = None;
        let mut failure = None;
        match run_adb_command(&args, &options.repository_path, timeout, runner) {
            Ok(result) => {
                let parsed = evidence(&result);
                match parsed {
                    Err(err) => {
                        failure = Some(err);
                        outcome = "tool-error";
                    }
                    Ok(value) => {
                        if result.timed_out || result.exit_code != 0 {
                            failure = Some(adb_command_failure(
                                &format!("Android instrumentation on {serial}"),
                                &result,
                            ));
                        } else if value.failed {
                            failure = Some(format!(
                                "Android instrumentation failed on {serial}{}",
                                output_reference(&result)
                            ));
                        } else if value.instrumentation_code != Some(-1) {
                            failure = Some(format!(
                                "Android instrumentation did not report a successful completion on {serial}{}",
                                output_reference(&result)
                            ));
                        } else if value.tests_started == 0 {
                            failure = Some(format!(
                                "Android instrumentation reported no tests executed on {serial}{}",
                                output_reference(&result)
                            ));
                        }
                        found = Some(value);
                    }
                }
                command = Some(result);
            }
            Err(err) => {
                failure = Some(err);
                outcome = "tool-error";
            }
        }
        if let Some(error) = &failure {
            first_failure.get_or_insert_with(|| error.clone());
            if outcome != "tool-error" {
                outcome = "failed";
            }
        }
        devices.push(record(serial, args, command, found, failure));
    }
    Ok(AndroidInstrumentationResult {
        devices,
        outcome,
        passed: outcome == "passed",
        failure: first_failure,
    })
}
fn output_reference(result: &AndroidCommandResult) -> String {
    result
        .output_file
        .as_ref()
        .map_or_else(String::new, |p| format!("; full output: {}", p.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::android_adb::AndroidCommandResult;
    #[test]
    fn accepts_specific_class_and_method_and_rejects_suite_selection() {
        let options = AndroidInstrumentationOptions {
            repository_path: ".".into(),
            serials: vec!["emulator-5554".into()],
            test_package: "com.example.app.test".into(),
            runner_class: "androidx.test.runner.AndroidJUnitRunner".into(),
            test_class: "com.example.LoginTest#rejectsInvalidPassword".into(),
            timeout_ms: Some(20_000),
        };
        assert!(validate(&options).is_ok());
        let mut invalid = options;
        invalid.test_class = "com.example.*".into();
        assert!(validate(&invalid).is_err());
    }
    #[test]
    fn requires_completion_and_at_least_one_started_test() {
        let result = AndroidCommandResult {
            exit_code: 0,
            output_file: None,
            line_count: None,
            tail: vec![
                "INSTRUMENTATION_STATUS_CODE: 1".into(),
                "INSTRUMENTATION_CODE: -1".into(),
            ],
            stdout: None,
            stderr: None,
            timed_out: false,
            launch_error_code: None,
        };
        let parsed = evidence(&result).unwrap();
        assert_eq!(parsed.tests_started, 1);
        assert_eq!(parsed.instrumentation_code, Some(-1));
    }
}
