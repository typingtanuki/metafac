//! Bounded platform-native process listing and host threshold checks.
use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use crate::system_resources::{SystemResources, get_system_resources};
use std::path::PathBuf;
const MAX_OUTPUT: usize = 1024 * 1024;
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
}
#[derive(Clone, Debug, PartialEq)]
pub struct HostDiagnostics {
    pub resources: SystemResources,
    pub processes: Vec<ProcessInfo>,
}
fn invalid_output() -> String {
    "Host process diagnostic returned invalid output".into()
}
fn parse_windows(line: &str) -> Result<ProcessInfo, String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                if quoted && chars.peek() == Some(&'"') {
                    current.push('"');
                    chars.next();
                } else {
                    quoted = !quoted
                }
            }
            ',' if !quoted => {
                fields.push(std::mem::take(&mut current));
            }
            _ => current.push(c),
        }
    }
    fields.push(current);
    let name = fields
        .first()
        .ok_or_else(invalid_output)?
        .trim()
        .to_string();
    let pid = fields
        .get(1)
        .ok_or_else(invalid_output)?
        .trim()
        .parse::<u32>()
        .map_err(|_| invalid_output())?;
    if name.is_empty() {
        return Err(invalid_output());
    }
    Ok(ProcessInfo { pid, name })
}
pub fn parse_host_process_list(stdout: &str, windows: bool) -> Result<Vec<ProcessInfo>, String> {
    let mut list = Vec::new();
    for line in stdout.lines().filter(|l| !l.trim().is_empty()) {
        let p = if windows {
            parse_windows(line)?
        } else {
            let line = line.trim();
            let (pid, name) = line
                .split_once(char::is_whitespace)
                .ok_or_else(invalid_output)?;
            let pid = pid.parse::<u32>().map_err(|_| invalid_output())?;
            let name = name.trim();
            if name.is_empty() {
                return Err(invalid_output());
            }
            ProcessInfo {
                pid,
                name: name.into(),
            }
        };
        list.push(p)
    }
    if list.is_empty() {
        return Err("Host process diagnostic returned no process data".into());
    }
    Ok(list)
}
pub fn get_host_diagnostics<R: CapturedCommandRunner>(
    runner: &R,
    windows: bool,
) -> Result<HostDiagnostics, String> {
    let (file, args) = if windows {
        (
            "tasklist.exe",
            vec!["/FO".into(), "CSV".into(), "/NH".into()],
        )
    } else {
        ("ps", vec!["-eo".into(), "pid=,comm=".into()])
    };
    let output = runner
        .run(&CapturedCommandOptions {
            file: PathBuf::from(file),
            args,
            cwd: std::env::current_dir()
                .map_err(|_| "Host process diagnostic failed".to_owned())?,
            timeout_ms: 5_000,
            max_output_bytes: MAX_OUTPUT,
            capture_tail: false,
        })
        .map_err(|_| "Host process diagnostic failed".to_owned())?;
    if output.timed_out
        || output.launch_error_code.is_some()
        || output.exit_code != 0
        || output.stdout_truncated
        || output.stderr_truncated
    {
        let reason = if output.timed_out {
            Some("timeout".to_owned())
        } else {
            output.launch_error_code
        };
        return Err(format!(
            "Host process diagnostic failed{}",
            reason
                .map(|reason| format!(" ({reason})"))
                .unwrap_or_default()
        ));
    }
    let processes = parse_host_process_list(&output.stdout, windows)?;
    Ok(HostDiagnostics {
        resources: get_system_resources(),
        processes,
    })
}
pub fn get_host_diagnostics_current() -> Result<HostDiagnostics, String> {
    get_host_diagnostics(&SystemCapturedCommandRunner, cfg!(target_os = "windows"))
}
pub fn check_process_count(
    diagnostics: Option<&HostDiagnostics>,
    maximum: usize,
) -> Result<(), String> {
    if maximum == 0 {
        return Err("Maximum process count must be a positive safe integer.".into());
    }
    let Some(d) = diagnostics else {
        return Err("Host diagnostics have not been collected or are invalid.".into());
    };
    if d.processes.iter().any(|p| p.name.trim().is_empty()) {
        return Err("Host diagnostics have not been collected or are invalid.".into());
    }
    if d.processes.len() <= maximum {
        Ok(())
    } else {
        Err(format!(
            "{} processes exceed the limit of {maximum}.",
            d.processes.len()
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CommandOutputError};

    #[test]
    fn parses_posix_and_windows_processes() {
        assert_eq!(
            parse_host_process_list("1 init\n42 node\n", false).unwrap()[1].name,
            "node"
        );
        assert_eq!(
            parse_host_process_list(
                "\"System Idle Process\",\"0\",\"Services\",\"0\",\"8 K\"",
                true
            )
            .unwrap()[0]
                .pid,
            0
        );
        assert!(parse_host_process_list("nonsense", true).is_err());
        assert!(parse_host_process_list("nonsense", false).is_err());
    }

    #[test]
    fn rejects_truncated_process_output() {
        let runner = |_: &CapturedCommandOptions| -> Result<CapturedCommand, CommandOutputError> {
            Ok(CapturedCommand {
                exit_code: 0,
                stdout: "1 init".to_owned(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: true,
                stderr_truncated: false,
            })
        };
        assert!(get_host_diagnostics(&runner, false).is_err());
    }
}
