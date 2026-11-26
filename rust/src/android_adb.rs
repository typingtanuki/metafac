//! Safe Android Debug Bridge selection, authorization, and diagnostics.
use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

pub const MAX_ANDROID_DEVICE_SERIALS: usize = 16;
pub const ADB_DISCOVERY_TIMEOUT_MS: u64 = 15_000;
pub const ADB_MUTATION_TIMEOUT_MS: u64 = 120_000;
pub const ANDROID_MUTATION_POLICY_TIMEOUT_MS: u64 = 15_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AndroidDeviceMutation {
    PushApk {
        serial: String,
        apk_path: PathBuf,
        destination: String,
    },
    InstallApk {
        serial: String,
        apk_path: PathBuf,
    },
    InstallApks {
        serial: String,
        apks_path: PathBuf,
        apks_sha256: String,
    },
    RunInstrumentation {
        serial: String,
        test_package: String,
        runner_class: String,
        test_class: String,
    },
}
pub trait AndroidDeviceMutationAuthorizer {
    fn authorize(&self, requests: &[AndroidDeviceMutation]) -> Result<bool, String>;
}
impl<F> AndroidDeviceMutationAuthorizer for F
where
    F: Fn(&[AndroidDeviceMutation]) -> Result<bool, String>,
{
    fn authorize(&self, requests: &[AndroidDeviceMutation]) -> Result<bool, String> {
        self(requests)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidCommandResult {
    pub exit_code: i32,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
    pub tail: Vec<String>,
    pub stdout: Option<String>,
    pub stderr: Option<String>,
    pub timed_out: bool,
    pub launch_error_code: Option<String>,
}
impl From<CommandOutput> for AndroidCommandResult {
    fn from(value: CommandOutput) -> Self {
        Self {
            exit_code: value.exit_code,
            output_file: Some(value.output_file),
            line_count: Some(value.line_count),
            tail: value.tail,
            stdout: None,
            stderr: None,
            timed_out: value.timed_out,
            launch_error_code: value.launch_error_code,
        }
    }
}
pub trait AndroidDeviceRunner {
    fn run(
        &self,
        file: &str,
        args: &[String],
        cwd: &Path,
        timeout_ms: u64,
    ) -> Result<AndroidCommandResult, String>;
}
impl<F> AndroidDeviceRunner for F
where
    F: Fn(&str, &[String], &Path, u64) -> Result<AndroidCommandResult, String>,
{
    fn run(
        &self,
        file: &str,
        args: &[String],
        cwd: &Path,
        timeout_ms: u64,
    ) -> Result<AndroidCommandResult, String> {
        self(file, args, cwd, timeout_ms)
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemAndroidDeviceRunner;
impl AndroidDeviceRunner for SystemAndroidDeviceRunner {
    fn run(
        &self,
        file: &str,
        args: &[String],
        cwd: &Path,
        timeout_ms: u64,
    ) -> Result<AndroidCommandResult, String> {
        let output = SystemCommandRunner
            .run(&CommandOutputOptions {
                file: PathBuf::from(file),
                args: args.to_vec(),
                cwd: cwd.to_path_buf(),
                tail_lines: Some(30),
                timeout_ms: Some(timeout_ms),
                print_tail: false,
            })
            .map_err(|e| e.to_string())?;
        Ok(output.into())
    }
}

pub fn validate_android_serials(serials: &[String]) -> Result<Vec<String>, String> {
    if serials.is_empty() || serials.len() > MAX_ANDROID_DEVICE_SERIALS {
        return Err(format!(
            "Select between 1 and {MAX_ANDROID_DEVICE_SERIALS} Android device serials"
        ));
    }
    let mut selected = Vec::with_capacity(serials.len());
    for serial in serials {
        if serial.is_empty()
            || !serial
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        {
            return Err(
                "Android device serials must contain only letters, digits, _, ., :, or -".into(),
            );
        }
        if selected.contains(serial) {
            return Err("Android device serials must be unique".into());
        }
        selected.push(serial.clone());
    }
    Ok(selected)
}

pub fn run_adb_command<R: AndroidDeviceRunner>(
    args: &[String],
    repository_path: &Path,
    timeout_ms: u64,
    runner: &R,
) -> Result<AndroidCommandResult, String> {
    if timeout_ms == 0 {
        return Err("ADB timeout must be a positive integer".into());
    }
    let result = runner.run("adb", args, repository_path, timeout_ms)?;
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "ADB is not installed{}",
            full_output_reference(
                result.output_file.as_deref().and_then(Path::to_str),
                result.line_count
            )
        ));
    }
    Ok(result)
}

/// Visits bounded-size lines from full logs, or the retained tail if no file exists.
pub fn visit_command_output_lines(
    result: &AndroidCommandResult,
    mut visit: impl FnMut(&str),
) -> Result<(), String> {
    if result.stdout.is_some() || result.stderr.is_some() {
        for line in format!(
            "{}\n{}",
            result.stdout.as_deref().unwrap_or(""),
            result.stderr.as_deref().unwrap_or("")
        )
        .lines()
        {
            visit(line);
        }
        return Ok(());
    }
    if let Some(path) = &result.output_file {
        let file = File::open(path)
            .map_err(|e| format!("Could not read command output {}: {e}", path.display()))?;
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

pub fn select_connected_android_serials<R: AndroidDeviceRunner>(
    repository_path: &Path,
    serials: &[String],
    runner: &R,
) -> Result<Vec<String>, String> {
    let selected = validate_android_serials(serials)?;
    let result = run_adb_command(
        &["devices".into()],
        repository_path,
        ADB_DISCOVERY_TIMEOUT_MS,
        runner,
    )?;
    if result.exit_code != 0 || result.timed_out {
        return Err(adb_command_failure("ADB device discovery", &result));
    }
    let mut connected = Vec::new();
    visit_command_output_lines(&result, |line| {
        let mut fields = line.split_whitespace();
        if let (Some(serial), Some("device")) = (fields.next(), fields.next()) {
            connected.push(serial.to_owned());
        }
    })?;
    let unavailable: Vec<_> = selected
        .iter()
        .filter(|serial| !connected.contains(serial))
        .cloned()
        .collect();
    if !unavailable.is_empty() {
        return Err(format!(
            "Selected ADB devices are not connected and authorized: {}",
            unavailable.join(", ")
        ));
    }
    Ok(selected)
}

pub fn authorize_android_device_mutations<A: AndroidDeviceMutationAuthorizer>(
    requests: &[AndroidDeviceMutation],
    authorizer: &A,
) -> Result<(), String> {
    if requests.is_empty() {
        return Err("At least one Android device mutation must be authorized".into());
    }
    if !authorizer.authorize(requests)? {
        return Err("Android device mutations were not authorized".into());
    }
    Ok(())
}
pub fn adb_command_failure(label: &str, result: &AndroidCommandResult) -> String {
    let status = if result.timed_out {
        "timed out".to_owned()
    } else {
        format!("failed (exit {})", result.exit_code)
    };
    format!(
        "{label} {status}{}{}",
        process_diagnostics(
            result.stderr.as_deref(),
            result.stdout.as_deref(),
            Some(&result.tail)
        ),
        full_output_reference(
            result.output_file.as_deref().and_then(Path::to_str),
            result.line_count
        )
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn serial_validation_is_strict_and_unique() {
        assert!(validate_android_serials(&["emulator-1".into()]).is_ok());
        assert!(validate_android_serials(&["bad serial".into()]).is_err());

        assert!(validate_android_serials(&[]).is_err());
    }
    #[test]
    fn adb_arguments_are_injected_without_shell() {
        let runner = |file: &str, args: &[String], _: &Path, timeout: u64| {
            assert_eq!(file, "adb");
            assert_eq!(args, &["devices"]);
            assert_eq!(timeout, ADB_DISCOVERY_TIMEOUT_MS);
            Ok(AndroidCommandResult {
                exit_code: 0,
                output_file: None,
                line_count: None,
                tail: vec![
                    "List of devices attached".into(),
                    "emulator-1 device product:x".into(),
                ],
                stdout: None,
                stderr: None,
                timed_out: false,
                launch_error_code: None,
            })
        };
        assert_eq!(
            select_connected_android_serials(Path::new("."), &["emulator-1".into()], &runner)
                .unwrap(),
            ["emulator-1"]
        );
    }
}
