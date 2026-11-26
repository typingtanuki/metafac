//! Bounded npm registry-signature and provenance verification.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use std::path::PathBuf;

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const DEFAULT_TAIL_LINES: usize = 30;

#[derive(Clone, Debug)]
pub struct NpmAuditSignaturesOptions {
    pub project_path: PathBuf,
    pub timeout_ms: Option<u64>,
    pub tail_lines: Option<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NpmAuditSignaturesResult {
    pub check: &'static str,
    pub passed: bool,
    pub exit_code: i32,
    pub output_file: PathBuf,
    pub line_count: usize,
    pub timed_out: bool,
}

fn resolved_path(path: &PathBuf) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("npm project path is required".into());
    }
    if path.is_absolute() {
        Ok(path.clone())
    } else {
        Ok(std::env::current_dir()
            .map_err(|error| format!("Could not resolve npm project path: {error}"))?
            .join(path))
    }
}

pub fn run_npm_audit_signatures(
    options: &NpmAuditSignaturesOptions,
    runner: &impl CommandRunner,
) -> Result<NpmAuditSignaturesResult, String> {
    let cwd = resolved_path(&options.project_path)?;
    let timeout_ms = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "npm audit signatures timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    let tail_lines = options.tail_lines.unwrap_or(DEFAULT_TAIL_LINES);
    #[cfg(windows)]
    let (file, args) = (
        PathBuf::from(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into())),
        vec![
            "/d".into(),
            "/s".into(),
            "/c".into(),
            "\"npm.cmd audit signatures\"".into(),
        ],
    );
    #[cfg(not(windows))]
    let (file, args) = (
        PathBuf::from("npm"),
        vec!["audit".into(), "signatures".into()],
    );
    let result = runner
        .run(&CommandOutputOptions {
            file,
            args,
            cwd,
            tail_lines: Some(tail_lines),
            timeout_ms: Some(timeout_ms),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    Ok(NpmAuditSignaturesResult {
        check: "registry-signatures-and-provenance",
        passed: result.exit_code == 0 && !result.timed_out && result.launch_error_code.is_none(),
        exit_code: result.exit_code,
        output_file: result.output_file,
        line_count: result.line_count,
        timed_out: result.timed_out,
    })
}

pub fn run_npm_audit_signatures_system(
    options: &NpmAuditSignaturesOptions,
) -> Result<NpmAuditSignaturesResult, String> {
    run_npm_audit_signatures(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::CommandOutput;
    #[cfg(not(windows))]
    use std::path::Path;
    use std::sync::Mutex;

    #[test]
    fn invokes_bounded_verification_and_reports_pass_separately() {
        let directory = tempfile::tempdir().unwrap();
        let observed = Mutex::new(None);
        let runner = |options: &CommandOutputOptions| {
            *observed.lock().unwrap() = Some(options.clone());
            Ok(CommandOutput {
                exit_code: 0,
                output_file: "/tmp/npm-signatures.log".into(),
                line_count: 4,
                tail: vec!["verified".into()],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let result = run_npm_audit_signatures(
            &NpmAuditSignaturesOptions {
                project_path: directory.path().into(),
                timeout_ms: None,
                tail_lines: None,
            },
            &runner,
        )
        .unwrap();
        assert!(result.passed);
        assert_eq!(result.check, "registry-signatures-and-provenance");
        assert_eq!(result.line_count, 4);
        let call = observed.into_inner().unwrap().unwrap();
        #[cfg(not(windows))]
        {
            assert_eq!(call.file.as_path(), Path::new("npm"));
            assert_eq!(call.args, ["audit", "signatures"]);
        }
        #[cfg(windows)]
        {
            assert_eq!(
                call.file,
                PathBuf::from(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()))
            );
            assert_eq!(
                call.args,
                ["/d", "/s", "/c", "\"npm.cmd audit signatures\""]
            );
        }
        assert_eq!(call.cwd, directory.path());
        assert_eq!(call.timeout_ms, Some(300_000));
        assert_eq!(call.tail_lines, Some(30));
    }

    #[test]
    fn invalid_limits_fail_closed_and_command_errors_are_not_passes() {
        let runner = |_options: &CommandOutputOptions| {
            Ok(CommandOutput {
                exit_code: 1,
                output_file: "failure.log".into(),
                line_count: 1,
                tail: Vec::new(),
                timed_out: true,
                launch_error_code: Some("ENOENT".into()),
            })
        };
        let options = NpmAuditSignaturesOptions {
            project_path: "/repo".into(),
            timeout_ms: Some(301_000),
            tail_lines: None,
        };
        assert!(
            run_npm_audit_signatures(&options, &runner)
                .unwrap_err()
                .contains("timeout")
        );
        let options = NpmAuditSignaturesOptions {
            project_path: "/repo".into(),
            timeout_ms: None,
            tail_lines: None,
        };
        assert!(!run_npm_audit_signatures(&options, &runner).unwrap().passed);
    }
}
