//! Safe SSH and SCP invocation with explicit argument boundaries.
use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use std::path::{Path, PathBuf};

const MAX_OUTPUT: usize = 1024 * 1024;
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SshTargetOptions {
    pub host: String,
    pub username: Option<String>,
    pub port: u16,
    pub timeout_ms: u64,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RemoteCommandResult {
    pub stdout: String,
    pub stderr: String,
}

fn validate_target(target: &SshTargetOptions) -> Result<String, String> {
    let host = &target.host;
    let valid_alias = !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
        && host.as_bytes()[0].is_ascii_alphanumeric()
        && host.as_bytes()[host.len() - 1].is_ascii_alphanumeric();
    if host.parse::<std::net::IpAddr>().is_err() && !valid_alias {
        return Err("SSH host must be a valid IP address or host alias".into());
    }
    if let Some(user) = &target.username {
        if user.is_empty()
            || user.len() > 32
            || !user.as_bytes()[0].is_ascii_alphabetic() && user.as_bytes()[0] != b'_'
            || !user
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'-')
        {
            return Err("SSH username is invalid".into());
        }
    }
    if target.port == 0 {
        return Err("SSH port must be between 1 and 65535".into());
    }
    if !(1_000..=300_000).contains(&target.timeout_ms) {
        return Err("SSH timeout must be between 1000 and 300000 milliseconds".into());
    }
    let address = if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{host}]")
    } else {
        host.clone()
    };
    Ok(match &target.username {
        Some(user) => format!("{user}@{address}"),
        None => address,
    })
}
fn remote_path(path: &str) -> Result<(), String> {
    let posix = path.starts_with('/')
        && path.split('/').skip(1).all(|s| {
            s.is_empty()
                || s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
        });
    let bytes = path.as_bytes();
    let windows = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'/'
        && path[3..].split('/').all(|s| {
            s.is_empty()
                || s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
        });
    if !(posix || windows) || path.split('/').any(|s| s == "..") {
        return Err("Remote path must be absolute (POSIX or Windows drive path) without whitespace, shell metacharacters, or '..' segments".into());
    }
    Ok(())
}
fn base_args(target: &SshTargetOptions, destination: &str, scp: bool) -> Vec<String> {
    let mut args = Vec::from([
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=yes".into(),
        "-o".into(),
        "ForwardAgent=no".into(),
        "-o".into(),
        "ClearAllForwardings=yes".into(),
        "-o".into(),
        format!("ConnectTimeout={}", target.timeout_ms.div_ceil(1000)),
        "-o".into(),
        "ServerAliveInterval=5".into(),
        "-o".into(),
        "ServerAliveCountMax=2".into(),
        if scp { "-P" } else { "-p" }.into(),
        target.port.to_string(),
    ]);
    if !scp {
        args.insert(0, "-T".into());
    } else {
        args.insert(0, "-B".into());
    }
    args.push(destination.into());
    args
}
fn invoke<R: CapturedCommandRunner>(
    runner: &R,
    binary: &str,
    args: Vec<String>,
    target: &SshTargetOptions,
    operation: &str,
) -> Result<RemoteCommandResult, String> {
    let output = runner
        .run(&CapturedCommandOptions {
            file: PathBuf::from(binary),
            args,
            cwd: std::env::current_dir().map_err(|_| format!("{operation} failed"))?,
            timeout_ms: target.timeout_ms,
            max_output_bytes: MAX_OUTPUT,
            capture_tail: false,
        })
        .map_err(|_| format!("{operation} failed"))?;
    if output.timed_out
        || output.launch_error_code.is_some()
        || output.exit_code != 0
        || output.stdout_truncated
        || output.stderr_truncated
    {
        let reason = if output.timed_out {
            Some("timeout".to_string())
        } else {
            output.launch_error_code.clone()
        };
        return Err(format!(
            "{operation} failed{}",
            reason.map(|r| format!(" ({r})")).unwrap_or_default()
        ));
    }
    Ok(RemoteCommandResult {
        stdout: output.stdout,
        stderr: output.stderr,
    })
}
pub fn execute_remote_command<R: CapturedCommandRunner>(
    target: &SshTargetOptions,
    command: &str,
    runner: &R,
) -> Result<RemoteCommandResult, String> {
    if command.trim().is_empty() || command.contains('\0') {
        return Err("Remote command is required".into());
    }
    let destination = validate_target(target)?;
    let mut args = base_args(target, &destination, false);
    args.push(command.into());
    invoke(runner, "ssh", args, target, "SSH command")
}
pub fn check_ssh_readiness<R: CapturedCommandRunner>(
    target: &SshTargetOptions,
    runner: &R,
) -> Result<(), String> {
    let destination = validate_target(target)?;
    let mut args = base_args(target, &destination, false);
    args.push("exit 0".into());
    invoke(runner, "ssh", args, target, "SSH readiness check").map(|_| ())
}
pub fn copy_file_to_remote<R: CapturedCommandRunner>(
    target: &SshTargetOptions,
    local: &Path,
    remote: &str,
    runner: &R,
) -> Result<(), String> {
    transfer(target, local, remote, runner, true)
}
pub fn copy_file_from_remote<R: CapturedCommandRunner>(
    target: &SshTargetOptions,
    local: &Path,
    remote: &str,
    runner: &R,
) -> Result<(), String> {
    transfer(target, local, remote, runner, false)
}
fn transfer<R: CapturedCommandRunner>(
    target: &SshTargetOptions,
    local: &Path,
    remote: &str,
    runner: &R,
    upload: bool,
) -> Result<(), String> {
    if local.as_os_str().is_empty() {
        return Err("Local path is required".into());
    }
    remote_path(remote)?;
    let destination = validate_target(target)?;
    let mut args = base_args(target, &destination, true);
    let remote = format!("{destination}:{remote}");
    let local = std::path::absolute(local)
        .map_err(|_| "Local path is required".to_string())?
        .to_string_lossy()
        .into_owned();
    if upload {
        args.extend([local, remote]);
    } else {
        args.extend([remote, local]);
    }
    invoke(
        runner,
        "scp",
        args,
        target,
        if upload { "SSH upload" } else { "SSH download" },
    )
    .map(|_| ())
}
#[allow(dead_code)]
fn default_runner() -> SystemCapturedCommandRunner {
    SystemCapturedCommandRunner
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CommandOutputError};
    struct Runner;
    impl CapturedCommandRunner for Runner {
        fn run(&self, o: &CapturedCommandOptions) -> Result<CapturedCommand, CommandOutputError> {
            assert!(o.args.iter().any(|x| x == "ForwardAgent=no"));
            assert!(o.args.iter().any(|x| x == "ClearAllForwardings=yes"));
            Ok(CapturedCommand {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        }
    }
    fn target() -> SshTargetOptions {
        SshTargetOptions {
            host: "host.invalid".into(),
            username: None,
            port: 22,
            timeout_ms: 30_000,
        }
    }
    #[test]
    fn ssh_validates_targets_and_forwards_disabled() {
        assert!(execute_remote_command(&target(), "true", &Runner).is_ok());
        let mut t = target();
        t.host = "-oProxyCommand=x".into();
        assert!(validate_target(&t).is_err());
        assert!(remote_path("/tmp/../x").is_err());
    }
}
